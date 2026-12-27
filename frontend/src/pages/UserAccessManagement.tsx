import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDate, todayDateString } from '../lib/format';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, ConfirmDialog, EmptyState, Field, Modal, PageHeader, Pagination, Skeleton } from '../components/ui';
import ManageAccessModal from '../components/ManageAccessModal';

interface EmployeeAccessSummary {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  status: string;
  roleName: string;
  roleSlug: string;
  designationTitle: string;
  locationCode: string | null;
  locationName: string | null;
  hasAccess: boolean;
  lastLoginAt: string | null;
  exitDate: string | null;
  permissionMode: 'role_default' | 'custom' | 'full_access';
  fullProjectAccess: boolean;
  assignedModuleCount: number;
}

type ListResponse = { employees: EmployeeAccessSummary[]; total?: number };
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

export default function UserAccessManagement() {
  const { user, has } = useAuth();
  const toast = useToast();
  const [items, setItems] = useState<EmployeeAccessSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [access, setAccess] = useState('');
  const [state, setState] = useState('active');
  const [never, setNever] = useState(false);
  const [sortBy, setSortBy] = useState('code_asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [changeAccess, setChangeAccess] = useState<{ ids: number[]; give: boolean; name?: string } | null>(null);
  const [passwordFor, setPasswordFor] = useState<EmployeeAccessSummary | null>(null);
  const [temporary, setTemporary] = useState('');
  const [resign, setResign] = useState<{ ids: number[]; name?: string } | null>(null);
  const [lastDay, setLastDay] = useState(todayDateString());
  const [note, setNote] = useState('');

  const canManagePeople = has('employees.manage');

  const filterQuery = useCallback(() => {
    const params = new URLSearchParams({ sortBy });
    if (search.trim()) params.set('search', search.trim());
    if (access) params.set('access', access);
    if (state) params.set('state', state);
    if (never) params.set('neverSignedIn', '1');
    return params;
  }, [search, sortBy, access, state, never]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = filterQuery();
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      const res = await api.get<ListResponse>(`/user-access/employees?${params.toString()}`);
      setItems(res.employees);
      setTotal(res.total ?? res.employees.length);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [filterQuery, page, pageSize]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  /** A changed filter shows other people, so ticks made before are dropped. */
  const filterBy = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
    setSelected([]);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const selectAllMatching = () => run(async () => {
    const ids: number[] = [];
    for (let p = 1; ids.length < total && p <= 20; p += 1) {
      const params = filterQuery();
      params.set('page', String(p));
      params.set('pageSize', '1000');
      const res = await api.get<ListResponse>(`/user-access/employees?${params.toString()}`);
      if (res.employees.length === 0) break;
      ids.push(...res.employees.map((e) => e.id));
    }
    setSelected([...new Set(ids)]);
  });

  const saveAccess = () => run(async () => {
    if (!changeAccess) return;
    const res = await api.post<{ changed: number; already: number; notAllowed: number }>('/user-access/app-access', { employeeIds: changeAccess.ids, give: changeAccess.give });
    toast.success(`Access ${changeAccess.give ? 'given to' : 'removed from'} ${people(res.changed)}.${res.notAllowed ? ` ${people(res.notAllowed)} left out: you cannot change the Super Admin, yourself, or a role above yours.` : ''}`);
    setChangeAccess(null);
    setSelected([]);
    await load();
  });

  const sendMail = () => run(async () => {
    const res = await api.post<{ sentTo: string }>(`/employees/${passwordFor!.id}/reset-password-mail`, {});
    toast.success(`Mail sent to ${res.sentTo}.`);
    setPasswordFor(null);
  });
  const makeTemporary = () => run(async () => {
    const res = await api.post<{ temporaryPassword: string }>(`/employees/${passwordFor!.id}/reset-password`, {});
    setTemporary(res.temporaryPassword);
  });
  const closePassword = () => { setPasswordFor(null); setTemporary(''); };

  const saveResigned = () => run(async () => {
    const res = await api.post<{ count: number }>('/employees/resigned', { employeeIds: resign!.ids, lastDay, note: note.trim() || undefined });
    toast.success(`${people(res.count)} marked as resigned.`);
    setResign(null);
    setSelected([]);
    await load();
  });
  const bringBack = (emp: EmployeeAccessSummary) => run(async () => {
    await api.post(`/employees/${emp.id}/status`, { status: 'active' });
    toast.success(`${emp.fullName} is active again. Give access if they need the app.`);
    await load();
  });

  const allOnPage = items.length > 0 && items.every((e) => selected.includes(e.id));

  return (
    <div className="touch w-full space-y-4">
      <PageHeader title="User Access" description="New employees get no access until you give it here." />

      <Card className="card-pad">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Find"><input type="search" className="input" placeholder="Name, employee ID, email or mobile" value={search} onChange={(e) => filterBy(setSearch)(e.target.value)} /></Field>
          <Field label="Access">
            <select className="input" value={access} onChange={(e) => filterBy(setAccess)(e.target.value)}>
              <option value="">Everyone</option>
              <option value="none">No access</option>
              <option value="given">Has access</option>
            </select>
          </Field>
          <Field label="Employees">
            <select className="input" value={state} onChange={(e) => filterBy(setState)(e.target.value)}>
              <option value="active">Working</option>
              <option value="left">Resigned or inactive</option>
              <option value="">All</option>
            </select>
          </Field>
          <Field label="Sort by">
            <select className="input" value={sortBy} onChange={(e) => filterBy(setSortBy)(e.target.value)}>
              <option value="code_asc">Employee ID (low to high)</option>
              <option value="code_desc">Employee ID (high to low)</option>
              <option value="name_asc">Name (A to Z)</option>
              <option value="name_desc">Name (Z to A)</option>
              <option value="role_asc">Role</option>
              <option value="status">Kind of access</option>
            </select>
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <label className="flex min-h-11 items-center gap-2 text-sm text-ink-700 sm:min-h-0">
            <input type="checkbox" checked={never} onChange={(e) => filterBy(setNever)(e.target.checked)} /> Never signed in
          </label>
          <span className="flex items-center gap-2 text-sm text-ink-600">
            {people(total)}
            <select aria-label="People per page" className="input w-auto" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
              {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n} per page</option>)}
            </select>
          </span>
        </div>
      </Card>

      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2">
          <strong className="mr-auto text-sm text-brand-900">{people(selected.length)} chosen</strong>
          {selected.length < total && <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void selectAllMatching()}>Choose all {total}</button>}
          <button type="button" className="btn-ghost btn-sm" onClick={() => setSelected([])}>Clear</button>
          <button type="button" className="btn-primary btn-sm" onClick={() => setChangeAccess({ ids: selected, give: true })}>Give access</button>
          <button type="button" className="btn-secondary btn-sm" onClick={() => setChangeAccess({ ids: selected, give: false })}>Remove access</button>
          {canManagePeople && selected.length <= 200 && <button type="button" className="btn-secondary btn-sm" onClick={() => { setNote(''); setResign({ ids: selected }); }}>Mark resigned</button>}
        </div>
      )}

      <Card>
        {error ? (
          <p role="alert" className="p-5 text-sm text-red-600">{error}</p>
        ) : loading && items.length === 0 ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : items.length === 0 ? (
          <EmptyState title="Nobody found" description="Change the filters or the search." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-10">
                    <input type="checkbox" aria-label="Choose everyone on this page" checked={allOnPage}
                      onChange={() => { const ids = items.map((e) => e.id); setSelected((prev) => (allOnPage ? prev.filter((x) => !ids.includes(x)) : [...new Set([...prev, ...ids])])); }} />
                  </th>
                  <th>Employee</th>
                  <th>Employee ID</th>
                  <th>Designation and role</th>
                  <th>Store</th>
                  <th>Access</th>
                  <th>Last sign-in</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((emp) => {
                  const own = emp.id === user?.id;
                  const fixed = own || emp.roleSlug === 'super_admin';
                  const left = emp.status === 'inactive';
                  return (
                    <tr key={emp.id}>
                      <td>
                        <input type="checkbox" aria-label={`Choose ${emp.fullName}`} checked={selected.includes(emp.id)}
                          onChange={() => setSelected((prev) => (prev.includes(emp.id) ? prev.filter((x) => x !== emp.id) : [...prev, emp.id]))} />
                      </td>
                      <td>
                        <p className="font-semibold text-ink-900">{emp.fullName}</p>
                        <p className="text-xs text-ink-500">{emp.email}</p>
                      </td>
                      <td className="font-mono font-semibold text-brand-800">{emp.employeeCode}</td>
                      <td>
                        <p className="text-sm font-medium text-ink-800">{emp.designationTitle}</p>
                        <p className="text-xs text-ink-500">{emp.roleName}</p>
                      </td>
                      <td>{emp.locationName ?? '—'}</td>
                      <td>
                        {left ? <Badge tone="neutral">{emp.exitDate ? `Resigned ${formatDate(emp.exitDate)}` : 'Inactive'}</Badge>
                          : !emp.hasAccess ? <Badge tone="danger">No access</Badge>
                            : emp.fullProjectAccess ? <Badge tone="warning">Full access</Badge>
                              : <Badge tone="success">{emp.permissionMode === 'custom' ? 'Custom access' : 'Access of the role'}</Badge>}
                        {!left && emp.hasAccess && <p className="mt-1 text-xs text-ink-500">{emp.assignedModuleCount} modules</p>}
                      </td>
                      <td className="whitespace-nowrap text-sm">{emp.lastLoginAt ? formatDate(emp.lastLoginAt) : 'Never'}</td>
                      <td>
                        <div className="flex justify-end gap-2">
                          {left ? (
                            canManagePeople && <button type="button" className="btn-secondary btn-sm whitespace-nowrap" disabled={busy} onClick={() => void bringBack(emp)}>Back to work</button>
                          ) : (
                            <>
                              {!emp.hasAccess && !fixed && <button type="button" className="btn-primary btn-sm whitespace-nowrap" onClick={() => setChangeAccess({ ids: [emp.id], give: true, name: emp.fullName })}>Give access</button>}
                              <button type="button" className={`${emp.hasAccess ? 'btn-primary' : 'btn-secondary'} btn-sm whitespace-nowrap`} onClick={() => setEditingId(emp.id)}>Manage access</button>
                              {canManagePeople && !own && <button type="button" className="btn-secondary btn-sm whitespace-nowrap" onClick={() => setPasswordFor(emp)}>Reset password</button>}
                              {canManagePeople && !fixed && <button type="button" className="btn-secondary btn-sm whitespace-nowrap" onClick={() => { setNote(''); setResign({ ids: [emp.id], name: emp.fullName }); }}>Resigned</button>}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {total > pageSize && <div className="border-t border-ink-100"><Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} /></div>}
      </Card>

      <ConfirmDialog
        open={changeAccess !== null}
        title={changeAccess?.give ? 'Give access?' : 'Remove access?'}
        description={changeAccess?.give
          ? `${changeAccess.name ?? people(changeAccess?.ids.length ?? 0)} can sign in and use what their role allows.`
          : `${people(changeAccess?.ids.length ?? 0)} will be signed out and cannot sign in until you give access again. Their records stay.`}
        confirmLabel={changeAccess?.give ? 'Give access' : 'Remove access'}
        tone={changeAccess?.give ? 'brand' : 'danger'}
        busy={busy}
        onClose={() => setChangeAccess(null)}
        onConfirm={() => void saveAccess()}
      />

      <Modal
        open={passwordFor !== null}
        onClose={closePassword}
        className="touch"
        title={`Reset the password of ${passwordFor?.fullName ?? ''}`}
        footer={<button type="button" className="btn-secondary" onClick={closePassword}>{temporary ? 'Done' : 'Cancel'}</button>}
      >
        {temporary ? (
          <div className="space-y-3 text-sm text-ink-700">
            <p>Give this password to them in person or by phone. It is shown only once, and they choose their own when they sign in.</p>
            <code className="block select-all rounded-lg border border-ink-200 bg-ink-50 p-3 font-mono text-lg font-bold text-ink-900">{temporary}</code>
          </div>
        ) : (
          <div className="space-y-4">
            <section className="rounded-lg border border-ink-200 p-3">
              <h3 className="text-sm font-semibold text-ink-900">Send a reset mail</h3>
              <p className="mt-1 text-sm text-ink-700">The mail goes to <strong className="break-all">{passwordFor?.email}</strong>. They choose a new password from the link, which works for 24 hours. Until then the present password keeps working.</p>
              <button type="button" className="btn-primary mt-3" disabled={busy} onClick={() => void sendMail()}>{busy ? 'Please wait…' : 'Send mail'}</button>
            </section>
            <section className="rounded-lg border border-ink-200 p-3">
              <h3 className="text-sm font-semibold text-ink-900">Make a temporary password</h3>
              <p className="mt-1 text-sm text-ink-700">For someone who does not use this mail address. The present password stops working and they are signed out.</p>
              <button type="button" className="btn-secondary mt-3" disabled={busy} onClick={() => void makeTemporary()}>Make temporary password</button>
            </section>
            {passwordFor && !passwordFor.hasAccess && <p className="text-sm text-amber-800">This person has no access yet. Give access as well, or they cannot sign in.</p>}
          </div>
        )}
      </Modal>

      <Modal
        open={resign !== null}
        onClose={() => setResign(null)}
        size="sm"
        className="touch"
        title={`Mark ${resign?.name ?? people(resign?.ids.length ?? 0)} as resigned`}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setResign(null)}>Cancel</button>
            <button type="button" className="btn-danger" disabled={busy || !lastDay} onClick={() => void saveResigned()}>{busy ? 'Saving…' : 'Mark resigned'}</button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-ink-700">They are signed out and leave the lists of working people. Their attendance and records stay.</p>
          <Field label="Last working day"><input type="date" className="input" max={todayDateString()} value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></Field>
          <Field label="Note (optional)"><input className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
      </Modal>

      <ManageAccessModal employeeId={editingId} onClose={() => setEditingId(null)} onSaved={() => void load()} />
    </div>
  );
}
