import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime, relativeTime } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Card, ConfirmDialog, EmptyState, Field, Pagination, Skeleton } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { DeleteRequest, EditorRequest, MasterData, Permissions, StatusRequest } from './types';

interface ChangeLogItem {
  id: number;
  action: string;
  entityType: string;
  entityId: number | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  actorName: string | null;
  actorCode: string | null;
  createdAt: string;
}

const ENTITY_NAMES: Record<string, string> = {
  location: 'Location',
  mall_floor: 'Floor',
  mall_section: 'Section',
  department: 'Department',
  designation: 'Designation',
};

const VERBS: [RegExp, string, string][] = [
  [/deactivated$/, 'Deactivated', 'bg-red-100 text-red-800'],
  [/(activated|restored)$/, 'Activated', 'bg-emerald-100 text-emerald-800'],
  [/(created|\.create)$/, 'Created', 'bg-brand-100 text-brand-800'],
  [/(deleted|\.delete)$/, 'Deleted', 'bg-red-100 text-red-800'],
  [/(updated|\.update)$/, 'Edited', 'bg-sky-100 text-sky-800'],
];

function describeAction(action: string): [string, string] {
  const match = VERBS.find(([re]) => re.test(action));
  return match ? [match[1], match[2]] : [action, 'bg-ink-100 text-ink-700'];
}

/** Best available name for the changed record, from the logged data or the current lists. */
function recordName(item: ChangeLogItem, data: MasterData): string {
  const fromLog = (item.after?.name ?? item.after?.title ?? item.before?.name ?? item.before?.title) as string | undefined;
  if (fromLog) return fromLog;
  const id = item.entityId;
  const lookup: Record<string, { id: number; name?: string; title?: string }[]> = {
    location: data.locations,
    mall_floor: data.floors,
    mall_section: data.sections,
    department: data.departments,
    designation: data.designations,
  };
  const found = lookup[item.entityType]?.find((r) => r.id === id);
  return found?.name ?? found?.title ?? `#${id ?? '—'}`;
}

function InactiveRecords({
  data,
  perms,
  onEdit,
  onStatus,
  onDelete,
}: {
  data: MasterData;
  perms: Permissions;
  onEdit: (r: EditorRequest) => void;
  onStatus: (r: StatusRequest) => void;
  onDelete: (r: DeleteRequest) => void;
}) {
  const groups: { label: string; items: { key: string; name: string; meta: string; request: StatusRequest; canEdit: boolean }[] }[] = [
    {
      label: 'Locations',
      items: data.locations.filter((l) => !l.isActive).map((l) => ({ key: `l${l.id}`, name: `${l.code} – ${l.name}`, meta: l.city ?? '', request: { kind: 'location' as const, record: l }, canEdit: perms.locations })),
    },
    {
      label: 'Floors',
      items: data.floors.filter((f) => !f.isActive).map((f) => ({ key: `f${f.id}`, name: f.name, meta: f.locationCode ?? '', request: { kind: 'floor' as const, record: f }, canEdit: perms.structure })),
    },
    {
      label: 'Sections',
      items: data.sections.filter((s) => !s.isActive).map((s) => ({ key: `s${s.id}`, name: s.name, meta: [s.locationCode, s.floorName].filter(Boolean).join(' · '), request: { kind: 'section' as const, record: s }, canEdit: perms.structure })),
    },
    {
      label: 'Departments',
      items: data.departments.filter((d) => !d.isActive).map((d) => ({ key: `d${d.id}`, name: d.name, meta: d.locationCode ?? 'All locations', request: { kind: 'department' as const, record: d }, canEdit: perms.structure })),
    },
    {
      label: 'Designations',
      items: data.designations.filter((d) => !d.isActive).map((d) => ({ key: `g${d.id}`, name: d.title, meta: d.departmentName ?? '', request: { kind: 'designation' as const, record: d }, canEdit: perms.designations })),
    },
  ].filter((g) => g.items.length > 0);

  return (
    <Card>
      <div className="border-b border-ink-200 px-4 py-3">
        <h2 className="section-title">Inactive records</h2>
        <p className="muted mt-0.5">Deactivated items are hidden from Employee Master filters and new assignments. Nothing is deleted, so you can bring them back here.</p>
      </div>
      {groups.length === 0 ? (
        <EmptyState compact title="Nothing is inactive" description="Every location, floor, section, department and designation is in use." />
      ) : (
        <div className="divide-y divide-ink-100">
          {groups.map((group) => (
            <div key={group.label} className="px-4 py-3">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
                {group.label} <span className="font-normal normal-case">({group.items.length})</span>
              </h3>
              <ul className="space-y-1.5">
                {group.items.map((item) => (
                  <li key={item.key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      <span className="text-ink-900">{item.name}</span>
                      {item.meta && <span className="ml-2 text-xs text-ink-500">{item.meta}</span>}
                    </span>
                    {item.canEdit && (
                      <div className="inline-flex items-center gap-1.5">
                        <button type="button" className="btn-secondary btn-sm" onClick={() => onEdit(item.request)}>
                          Edit
                        </button>
                        <button type="button" className="btn-ghost btn-sm text-brand-700" onClick={() => onStatus(item.request)}>
                          Reactivate
                        </button>
                        <button type="button" className="btn-danger btn-sm" onClick={() => onDelete(item.request)}>
                          Delete
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function ChangeLog({ data }: { data: MasterData }) {
  const [items, setItems] = useState<ChangeLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (entityType) params.set('entityType', entityType);
      const res = await api.get<{ items: ChangeLogItem[]; total: number }>(`/store-org/change-log?${params.toString()}`);
      setItems(res.items);
      setTotal(res.total);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, entityType]);

  useEffect(() => {
    void load();
  }, [load]);
  useSocketEvent('org:structure-updated', () => void load());

  return (
    <Card>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-ink-200 px-4 py-3">
        <div>
          <h2 className="section-title">Master data change log</h2>
          <p className="muted mt-0.5">Who created, edited, activated or deactivated each record, and when.</p>
        </div>
        <label className="block">
          <span className="label">Record type</span>
          <select
            className="input w-auto"
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All types</option>
            {Object.entries(ENTITY_NAMES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
          <p className="text-sm text-red-700">{error}</p>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="p-4">
          <Skeleton lines={5} />
        </div>
      ) : items.length === 0 ? (
        <EmptyState compact title="No changes recorded yet" description="Changes to locations, floors, sections, departments and designations will appear here." />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-base">
            <caption className="sr-only">Master data change log</caption>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Change</th>
                <th scope="col">Record</th>
                <th scope="col">By</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const [verb, tone] = describeAction(item.action);
                return (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap">
                      <span title={formatDateTime(item.createdAt)}>{relativeTime(item.createdAt)}</span>
                      <span className="block text-xs text-ink-500">{formatDateTime(item.createdAt)}</span>
                    </td>
                    <td>
                      <span className={`badge ${tone}`}>{verb}</span>
                    </td>
                    <td>
                      <span className="text-xs text-ink-500">{ENTITY_NAMES[item.entityType] ?? item.entityType}</span>
                      <span className="block font-medium text-ink-900">{recordName(item, data)}</span>
                    </td>
                    <td>
                      {item.actorName ?? 'System'}
                      {item.actorCode && <span className="block font-mono text-xs text-ink-500">{item.actorCode}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="border-t border-ink-100">
        <Pagination page={page} pageSize={20} total={total} onPage={setPage} />
      </div>
    </Card>
  );
}

export function SettingsTab({
  data,
  perms,
  onEdit,
  onStatus,
  onDelete,
}: {
  data: MasterData;
  perms: Permissions;
  onEdit: (r: EditorRequest) => void;
  onStatus: (r: StatusRequest) => void;
  onDelete: (r: DeleteRequest) => void;
}) {
  const { user } = useAuth();
  const toast = useToast();
  const isSuperAdmin = user?.roleSlug === 'super_admin' || (user?.roleLevel ?? 0) >= 100;
  const [resetOpen, setResetOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [resetBusy, setResetBusy] = useState(false);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <InactiveRecords data={data} perms={perms} onEdit={onEdit} onStatus={onStatus} onDelete={onDelete} />
        <ChangeLog data={data} />
      </div>

      {isSuperAdmin && (
        <Card className="card-pad border-red-200 bg-red-50/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-red-900">Reset Database to Admin-Only Data</h2>
              <p className="mt-0.5 text-xs text-red-700">
                Removes all non-admin employees, designations, floors, sections, departments, attendance, and operational records. Only your Super Admin account, roles, and permissions are kept.
              </p>
            </div>
            <button
              type="button"
              className="btn-danger btn-sm shrink-0"
              onClick={() => { setConfirmText(''); setResetOpen(true); }}
            >
              Reset to Admin-Only
            </button>
          </div>
        </Card>
      )}

      <ConfirmDialog
        open={resetOpen}
        title="Reset Database to Admin-Only Data?"
        confirmLabel={resetBusy ? 'Resetting…' : 'Confirm Reset'}
        tone="danger"
        busy={resetBusy}
        onClose={() => !resetBusy && setResetOpen(false)}
        onConfirm={async () => {
          if (confirmText.trim().toUpperCase() !== 'RESET') {
            toast.error('Type RESET to confirm.');
            return;
          }
          setResetBusy(true);
          try {
            const res = await api.post<{ removedEmployees: number; removedDesignations: number }>('/admin/reset-admin-only', { confirm: 'RESET' });
            toast.success(`Reset complete: removed ${res.removedEmployees} employee(s) and ${res.removedDesignations} designation(s). Only Admin data remains.`);
            setResetOpen(false);
            announceStructureChange();
            window.dispatchEvent(new CustomEvent('org:synced'));
          } catch (err) {
            toast.error(errorMessage(err));
          } finally {
            setResetBusy(false);
          }
        }}
      >
        <p className="text-sm text-ink-700">
          This will permanently remove all non-admin employees, all designations, floors, sections, departments, attendance, stock, sales, and logs. Only Super Admin accounts, roles, and permissions will remain.
        </p>
        <div className="mt-3">
          <Field label="Type RESET to confirm" required>
            <input
              className="input font-mono"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="RESET"
            />
          </Field>
        </div>
      </ConfirmDialog>
    </div>
  );
}
