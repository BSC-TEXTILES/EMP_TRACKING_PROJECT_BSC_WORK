import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { Badge, Card, EmptyState, Skeleton } from './ui';

interface AuditLogItem {
  id: number;
  bulkBatchId: string | null;
  operationType: 'single' | 'bulk' | 'rollback';
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  previousLocationName: string | null;
  newLocationName: string | null;
  previousDepartmentName: string | null;
  newDepartmentName: string | null;
  previousFloorName: string | null;
  newFloorName: string | null;
  previousSectionName: string | null;
  newSectionName: string | null;
  previousDesignationTitle: string | null;
  newDesignationTitle: string | null;
  previousRoleName: string | null;
  newRoleName: string | null;
  previousManagerName: string | null;
  newManagerName: string | null;
  previousStatus: string | null;
  newStatus: string | null;
  changedFields: string[];
  reason: string | null;
  updatedByName: string;
  rolledBackAt: string | null;
  createdAt: string;
}

export default function OrgAssignmentAuditSection() {
  const toast = useToast();
  const { user, has } = useAuth();
  const canRollback =
    user?.roleSlug === 'super_admin' ||
    (user?.roleLevel ?? 0) >= 90 ||
    has('org.manage') ||
    has('employees.manage') ||
    has('hierarchy.manage');

  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [opType, setOpType] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rollingBackKey, setRollingBackKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (opType !== 'all') qs.set('operationType', opType);
      if (search.trim()) qs.set('search', search.trim());
      const res = await api.get<{ items: AuditLogItem[]; total: number }>(`/store-org/assignments/history?${qs.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, opType, search, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const handler = () => void load();
    window.addEventListener('org:synced', handler);
    return () => window.removeEventListener('org:synced', handler);
  }, [load]);

  const handleRollback = async (opts: { logId?: number; bulkBatchId?: string }) => {
    const label = opts.bulkBatchId ? `entire batch ${opts.bulkBatchId}` : `assignment #${opts.logId}`;
    if (!window.confirm(`Roll back ${label} to previous values?`)) return;
    const key = opts.bulkBatchId ?? String(opts.logId);
    setRollingBackKey(key);
    try {
      const res = await api.post<{ rolledBackCount: number }>('/store-org/assignments/rollback', opts);
      toast.success(`Rolled back ${res.rolledBackCount} record(s).`);
      window.dispatchEvent(new CustomEvent('org:synced'));
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRollingBackKey(null);
    }
  };

  const renderDiffs = (item: AuditLogItem) => {
    const diffs: string[] = [];
    if (item.changedFields.includes('location')) diffs.push(`Location: ${item.previousLocationName ?? '—'} → ${item.newLocationName ?? '—'}`);
    if (item.changedFields.includes('department')) diffs.push(`Dept: ${item.previousDepartmentName ?? 'Unassigned'} → ${item.newDepartmentName ?? 'Unassigned'}`);
    if (item.changedFields.includes('floor')) diffs.push(`Floor: ${item.previousFloorName ?? '—'} → ${item.newFloorName ?? '—'}`);
    if (item.changedFields.includes('section')) diffs.push(`Section: ${item.previousSectionName ?? '—'} → ${item.newSectionName ?? '—'}`);
    if (item.changedFields.includes('designation')) diffs.push(`Desig: ${item.previousDesignationTitle ?? '—'} → ${item.newDesignationTitle ?? '—'}`);
    if (item.changedFields.includes('role')) diffs.push(`Role: ${item.previousRoleName ?? '—'} → ${item.newRoleName ?? '—'}`);
    if (item.changedFields.includes('manager')) diffs.push(`Manager: ${item.previousManagerName ?? '—'} → ${item.newManagerName ?? '—'}`);
    if (item.changedFields.includes('status')) diffs.push(`Status: ${item.previousStatus ?? '—'} → ${item.newStatus ?? '—'}`);
    return diffs;
  };

  return (
    <Card className="card-pad space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-ink-900">Department & Bulk Assignment Audit Trail</h3>
          <p className="text-xs text-ink-500">
            Every single and bulk organisational change with reference IDs and safe rollback.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            className="input py-1.5 text-xs w-56"
            placeholder="Search employee, batch ID, dept…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <select
            className="input py-1.5 text-xs"
            value={opType}
            onChange={(e) => {
              setOpType(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">All Operations</option>
            <option value="single">Single</option>
            <option value="bulk">Bulk</option>
            <option value="rollback">Rollback</option>
          </select>
        </div>
      </div>

      {loading ? (
        <Skeleton lines={5} />
      ) : items.length === 0 ? (
        <EmptyState compact title="No assignment history yet" description="Single and bulk department/role changes will appear here." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-ink-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-ink-50 text-ink-600">
              <tr>
                <th className="px-3 py-2 font-semibold">Timestamp</th>
                <th className="px-3 py-2 font-semibold">Type / Batch</th>
                <th className="px-3 py-2 font-semibold">Employee</th>
                <th className="px-3 py-2 font-semibold">Changes</th>
                <th className="px-3 py-2 font-semibold">Updated By</th>
                {canRollback && <th className="px-3 py-2 font-semibold text-right">Rollback</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-ink-50/40">
                  <td className="px-3 py-2 whitespace-nowrap text-ink-500">{formatDateTime(item.createdAt)}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-col gap-1">
                      <Badge
                        tone={
                          item.operationType === 'bulk'
                            ? 'brand'
                            : item.operationType === 'rollback'
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {item.operationType}
                      </Badge>
                      {item.bulkBatchId && (
                        <span className="font-mono text-[10px] text-ink-500">{item.bulkBatchId}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <p className="font-semibold text-ink-900">{item.employeeName}</p>
                    <p className="text-[11px] text-ink-500 font-mono">{item.employeeCode}</p>
                  </td>
                  <td className="px-3 py-2">
                    <ul className="space-y-0.5">
                      {renderDiffs(item).map((d, idx) => (
                        <li key={idx} className="text-ink-700">{d}</li>
                      ))}
                    </ul>
                    {item.reason && <p className="text-[11px] text-ink-400 mt-0.5">Note: {item.reason}</p>}
                  </td>
                  <td className="px-3 py-2 text-ink-700">{item.updatedByName}</td>
                  {canRollback && (
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {item.operationType === 'rollback' ? (
                        <span className="text-[11px] text-ink-400">Rollback entry</span>
                      ) : item.rolledBackAt ? (
                        <Badge tone="neutral">Rolled back</Badge>
                      ) : (
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            className="btn-secondary btn-xs cursor-pointer"
                            disabled={rollingBackKey === String(item.id)}
                            onClick={() => void handleRollback({ logId: item.id })}
                          >
                            Undo
                          </button>
                          {item.bulkBatchId && (
                            <button
                              type="button"
                              className="btn-secondary btn-xs cursor-pointer text-rose-700"
                              disabled={rollingBackKey === item.bulkBatchId}
                              onClick={() => void handleRollback({ bulkBatchId: item.bulkBatchId! })}
                            >
                              Undo Batch
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > 20 && (
        <div className="flex items-center justify-between text-xs text-ink-500">
          <span>Total: {total}</span>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary btn-xs" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Prev
            </button>
            <span>Page {page}</span>
            <button type="button" className="btn-secondary btn-xs" disabled={page * 20 >= total} onClick={() => setPage((p) => p + 1)}>
              Next
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}
