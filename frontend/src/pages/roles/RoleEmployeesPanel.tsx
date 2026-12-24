import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Avatar, Badge, ConfirmDialog, EmptyState, Field, Modal, Skeleton, StatusBadge } from '../../components/ui';
import { Icon } from '../../components/icons';
import { cx } from '../../lib/format';

export interface RoleEmployee {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  mobile: string | null;
  photoUrl: string | null;
  status: string;
  departmentName: string | null;
  designationTitle: string | null;
  locationName: string | null;
  locationCode: string | null;
}

interface RoleEmployeesPanelProps {
  role: { id: number; name: string };
  canManage: boolean;
  actorId: number | null;
  isUnrestricted: boolean;
  onChanged: () => void;
}

interface CandidateDto {
  id: number;
  fullName: string;
  employeeCode: string;
  roleId?: number;
  roleName: string;
  roleSlug?: string;
  email?: string;
  designationTitle?: string | null;
  locationName?: string | null;
}

interface AssigneeOption {
  id: number;
  fullName: string;
  employeeCode: string;
  roleName: string;
  roleSlug: string;
  email: string;
  designationTitle: string | null;
  locationName: string | null;
}

export function RoleEmployeesPanel({ role, canManage, actorId, isUnrestricted, onChanged }: RoleEmployeesPanelProps) {
  const toast = useToast();
  const [employees, setEmployees] = useState<RoleEmployee[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const seqRef = useRef(0);

  const [assignOpen, setAssignOpen] = useState(false);
  const [unassignTarget, setUnassignTarget] = useState<RoleEmployee | null>(null);
  const [unassignBusy, setUnassignBusy] = useState(false);
  const [unassignError, setUnassignError] = useState('');

  useEffect(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    api
      .get<{ employees: RoleEmployee[] }>(`/employees/roles/${role.id}/employees`)
      .then((res) => {
        if (seq !== seqRef.current) return;
        setEmployees(res.employees ?? []);
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setError(errorMessage(err));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [role.id, loadKey]);

  const reload = () => setLoadKey((key) => key + 1);

  const confirmUnassign = async () => {
    if (!unassignTarget) return;
    setUnassignBusy(true);
    setUnassignError('');
    try {
      await api.del(`/employees/roles/${role.id}/employees/${unassignTarget.id}`);
      toast.success(`${unassignTarget.fullName} was unassigned from ${role.name}.`);
      setUnassignTarget(null);
      reload();
      onChanged();
    } catch (err) {
      setUnassignError(errorMessage(err));
    } finally {
      setUnassignBusy(false);
    }
  };

  const list = employees ?? [];
  const listTitle = `Employees with the ${role.name} role`;
  const disabledReason = canManage ? null : 'You do not have permission to change the members of this role.';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink-800">{listTitle}</h3>
          <p className="mt-0.5 text-xs text-ink-500">
            {employees === null ? 'Loading assigned employees…' : `${list.length} active employee(s) currently hold this role.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={reload}
            disabled={loading}
            aria-label="Reload employees for this role"
          >
            <Icon name="refresh" size={14} className={loading ? 'animate-spin' : undefined} />
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => setAssignOpen(true)}
            disabled={!canManage}
            title={disabledReason ?? undefined}
          >
            <Icon name="plus" size={14} />
            Assign employee
          </button>
        </div>
      </div>

      {!canManage && !loading && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5 text-xs text-ink-600">
          <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-ink-500" />
          <span>{disabledReason}</span>
        </div>
      )}

      {loading && employees === null ? (
        <div className="py-3">
          <Skeleton lines={5} />
        </div>
      ) : error && employees === null ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-700">
          <span className="flex items-start gap-2">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
            <span>Couldn&apos;t load employees for this role: {error}</span>
          </span>
          <button type="button" className="btn-secondary btn-sm" onClick={reload}>
            Retry
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <span>Couldn&apos;t refresh employees: {error}</span>
              <button type="button" className="btn-secondary btn-sm" onClick={reload} disabled={loading}>
                Retry
              </button>
            </div>
          )}

          {list.length === 0 ? (
            <EmptyState
              title={`No employees have the ${role.name} role`}
              description="Assign employees to this role to grant its permissions and location scope."
              action={
                canManage ? (
                  <button type="button" className="btn-primary btn-sm" onClick={() => setAssignOpen(true)}>
                    <Icon name="plus" size={14} />
                    Assign employee
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="hidden overflow-x-auto rounded-lg border border-ink-200 md:block">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Employee ID</th>
                      <th>Designation</th>
                      <th>Location</th>
                      <th>Status</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((employee) => (
                      <tr key={employee.id}>
                        <td>
                          <div className="flex items-center gap-2.5">
                            <Avatar name={employee.fullName} src={employee.photoUrl} size={32} />
                            <div className="min-w-0">
                              <p className="font-medium text-ink-900">{employee.fullName}</p>
                              <p className="truncate text-xs text-ink-500">{employee.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="font-mono text-xs font-semibold text-brand-800">{employee.employeeCode}</td>
                        <td>
                          <p className="text-sm text-ink-800">{employee.designationTitle || '—'}</p>
                          <p className="text-xs text-ink-500">{employee.departmentName || '—'}</p>
                        </td>
                        <td>
                          {employee.locationName ? (
                            <>
                              <p className="text-sm text-ink-800">{employee.locationName}</p>
                              <p className="text-xs text-ink-500">{employee.locationCode || '—'}</p>
                            </>
                          ) : (
                            <span className="text-ink-400">—</span>
                          )}
                        </td>
                        <td>
                          <StatusBadge status={employee.status} />
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            disabled={!canManage}
                            title={disabledReason ?? `Unassign ${employee.fullName} from ${role.name}`}
                            onClick={() => {
                              setUnassignError('');
                              setUnassignTarget(employee);
                            }}
                          >
                            Unassign
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <ul className="divide-y divide-ink-100 overflow-hidden rounded-lg border border-ink-200 md:hidden">
                {list.map((employee) => (
                  <li key={employee.id} className="space-y-3 p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar name={employee.fullName} src={employee.photoUrl} size={34} />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink-900">{employee.fullName}</p>
                          <p className="truncate text-xs text-ink-500">{employee.email}</p>
                        </div>
                      </div>
                      <StatusBadge status={employee.status} />
                    </div>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                      <div>
                        <dt className="text-ink-500">Employee ID</dt>
                        <dd className="font-mono font-semibold text-brand-800">{employee.employeeCode}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-500">Location</dt>
                        <dd className="text-ink-800">{employee.locationName || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-500">Designation</dt>
                        <dd className="text-ink-800">{employee.designationTitle || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-500">Department</dt>
                        <dd className="text-ink-800">{employee.departmentName || '—'}</dd>
                      </div>
                    </dl>
                    <button
                      type="button"
                      className="btn-secondary btn-sm w-full"
                      disabled={!canManage}
                      title={disabledReason ?? `Unassign ${employee.fullName} from ${role.name}`}
                      onClick={() => {
                        setUnassignError('');
                        setUnassignTarget(employee);
                      }}
                    >
                      Unassign
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      <AssignEmployeeModal
        open={assignOpen}
        role={role}
        assignedIds={useMemo(() => new Set(list.map((employee) => employee.id)), [list])}
        actorId={actorId}
        isUnrestricted={isUnrestricted}
        onClose={() => setAssignOpen(false)}
        onAssigned={() => {
          setAssignOpen(false);
          reload();
          onChanged();
        }}
      />

      <ConfirmDialog
        open={unassignTarget !== null}
        title="Unassign employee from role"
        description={
          unassignTarget
            ? `${unassignTarget.fullName} (${unassignTarget.employeeCode}) will be moved from ${role.name} to the default Employee role.`
            : undefined
        }
        confirmLabel="Unassign"
        tone="danger"
        busy={unassignBusy}
        onClose={() => {
          if (!unassignBusy) {
            setUnassignTarget(null);
            setUnassignError('');
          }
        }}
        onConfirm={() => void confirmUnassign()}
      >
        <p className="text-sm text-ink-600">
          Their permissions will immediately follow the default Employee role. You can assign them to another role at any time.
        </p>
        {unassignError && (
          <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
            <span>{unassignError}</span>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}

interface AssignEmployeeModalProps {
  open: boolean;
  role: { id: number; name: string };
  assignedIds: Set<number>;
  actorId: number | null;
  isUnrestricted: boolean;
  onClose: () => void;
  onAssigned: () => void;
}

function AssignEmployeeModal({ open, role, assignedIds, actorId, isUnrestricted, onClose, onAssigned }: AssignEmployeeModalProps) {
  const toast = useToast();
  const [candidates, setCandidates] = useState<CandidateDto[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState('');
  const seqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    setCandidates(null);
    setSearch('');
    setSelectedId(null);
    setApiError('');

    (async () => {
      try {
        let list: CandidateDto[] | null = null;
        try {
          const res = await api.get<{ employees?: CandidateDto[] }>('/user-access/employees?pageSize=500&sortBy=name_asc');
          if (Array.isArray(res.employees)) list = res.employees;
        } catch {
          list = null;
        }
        if (list === null) {
          const res = await api.get<{ items?: CandidateDto[] }>('/employees?pageSize=500');
          list = res.items ?? [];
        }
        if (seq !== seqRef.current) return;
        setCandidates(list);
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(errorMessage(err));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    })();
  }, [open, loadKey]);

  const eligible = useMemo(() => {
    return (candidates ?? []).filter((candidate) => {
      if (assignedIds.has(candidate.id)) return false;
      if (!isUnrestricted) {
        if (actorId !== null && candidate.id === actorId) return false;
        if (candidate.roleSlug === 'super_admin') return false;
      }
      return true;
    });
  }, [candidates, assignedIds, isUnrestricted, actorId]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return eligible;
    return eligible.filter((candidate) =>
      [candidate.fullName, candidate.employeeCode, candidate.email ?? '', candidate.roleName, candidate.designationTitle ?? '', candidate.locationName ?? '']
        .some((value) => value.toLowerCase().includes(term)),
    );
  }, [eligible, search]);

  const requestClose = () => {
    if (submitting) return;
    onClose();
  };

  const submit = async () => {
    if (submitting) return;
    const target = eligible.find((candidate) => candidate.id === selectedId);
    if (!target) {
      setApiError('Select an employee to assign to this role.');
      return;
    }
    setSubmitting(true);
    setApiError('');
    try {
      await api.post(`/employees/roles/${role.id}/employees`, { employeeId: target.id });
      toast.success(`${target.fullName} was assigned to ${role.name}.`);
      onAssigned();
    } catch (err) {
      setApiError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={requestClose}
      title={`Assign employee to ${role.name}`}
      description="Employees hold one role at a time. Assigning moves the employee from their current role."
      size="lg"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void submit()}
            disabled={submitting || loading || selectedId === null || candidates === null}
            aria-busy={submitting || undefined}
          >
            {submitting ? 'Assigning…' : 'Assign employee'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {apiError && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
            <span>{apiError}</span>
          </div>
        )}

        {loading ? (
          <div className="py-3">
            <Skeleton lines={6} />
          </div>
        ) : error && candidates === null ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-700">
            <span className="flex items-start gap-2">
              <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
              <span>Couldn&apos;t load employees: {error}</span>
            </span>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setLoadKey((key) => key + 1)}>
              Retry
            </button>
          </div>
        ) : candidates !== null && eligible.length === 0 ? (
          <EmptyState
            title="No employees available to assign"
            description="Everyone in your scope already holds this role, or there are no eligible employees you can manage."
          />
        ) : (
          <>
            <Field label="Search employees" hint="Filter by name, employee ID, email, role, designation or location.">
              <div className="relative">
                <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
                <input
                  type="search"
                  className="input pl-9 pr-8"
                  placeholder="Search employees…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  disabled={submitting}
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear employee search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                  >
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
            </Field>

            {filtered.length === 0 ? (
              <EmptyState
                compact
                title="No employees match your search"
                description={`Nothing matched "${search.trim()}". Try another name or employee ID.`}
                action={
                  <button type="button" className="btn-secondary btn-sm" onClick={() => setSearch('')}>
                    Clear search
                  </button>
                }
              />
            ) : (
              <fieldset disabled={submitting} className="min-w-0">
                <legend className="label">
                  Choose an employee <span className="text-ink-400">({filtered.length})</span>
                </legend>
                <div className="max-h-72 overflow-y-auto rounded-lg border border-ink-200">
                  <ul className="divide-y divide-ink-100">
                    {filtered.map((candidate) => {
                      const selected = selectedId === candidate.id;
                      return (
                        <li key={candidate.id}>
                          <label
                            className={cx(
                              'flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-ink-50',
                              selected && 'bg-brand-50/70 hover:bg-brand-50',
                            )}
                          >
                            <input
                              type="radio"
                              name={`assign-employee-${role.id}`}
                              className="mt-1.5 h-4 w-4 shrink-0 accent-brand-600"
                              checked={selected}
                              onChange={() => {
                                setSelectedId(candidate.id);
                                setApiError('');
                              }}
                            />
                            <Avatar name={candidate.fullName} size={30} />
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="text-sm font-medium text-ink-900">{candidate.fullName}</span>
                                <code className="font-mono text-[11px] text-ink-500">{candidate.employeeCode}</code>
                              </span>
                              {(candidate.designationTitle || candidate.locationName) && (
                                <span className="mt-0.5 block text-xs text-ink-500">
                                  {[candidate.designationTitle, candidate.locationName].filter(Boolean).join(' · ')}
                                </span>
                              )}
                              <span className="mt-0.5 block text-xs text-ink-500">
                                Current role: <span className="font-medium text-ink-700">{candidate.roleName}</span>
                              </span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </fieldset>
            )}

            {!isUnrestricted && (
              <p className="text-xs text-ink-500">
                Only employees ranked below your role are listed. You can assign roles at or below your own level.
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

export default RoleEmployeesPanel;
