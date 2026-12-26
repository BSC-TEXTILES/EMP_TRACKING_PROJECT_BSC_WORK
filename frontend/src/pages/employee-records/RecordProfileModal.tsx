import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Badge, Modal, Skeleton } from '../../components/ui';
import { LABEL, SENSITIVE_FIELDS, valueOf, type EmployeeRecord, type FieldKey } from './types';

interface HistoryRow { id: number; field: string; fieldLabel: string; oldValue: string | null; newValue: string | null; source: string; changedAt: string; changedByName: string | null }

const GROUPS: { title: string; keys: FieldKey[] }[] = [
  { title: 'Basic details', keys: ['employeeCode', 'fullName', 'gender', 'dateOfBirth'] },
  { title: 'Employment', keys: ['employmentStatus', 'joiningDate'] },
  { title: 'Contact & health', keys: ['email', 'phone', 'bloodGroup'] },
  { title: 'Government IDs', keys: ['panNumber', 'uanNumber'] },
  { title: 'Location & floor', keys: ['location', 'floor'] },
  { title: 'Section & division', keys: ['section', 'division'] },
  { title: 'Designation & department', keys: ['designation', 'department'] },
  { title: 'Shift', keys: ['shift'] },
];
const SOURCE: Record<string, string> = { manual: 'Edited', import: 'Excel import', created: 'Added' };

const when = (v: string) => {
  const d = new Date(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString();
};

export function RecordProfileModal({
  id,
  canManage,
  onClose,
  onEdit,
}: {
  id: number;
  canManage: boolean;
  onClose: () => void;
  onEdit: (record: EmployeeRecord) => void;
}) {
  const [record, setRecord] = useState<EmployeeRecord | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ record: EmployeeRecord; history: HistoryRow[] }>(`/employee-master/records/${id}`);
      setRecord(res.record);
      setHistory(res.history);
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('employees:updated', () => { void load(); });

  return (
    <Modal
      open
      onClose={onClose}
      title={record ? `${record.fullName} · ${record.employeeCode}` : 'Employee Profile'}
      size="lg"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          {record && canManage && (
            <button type="button" className="btn-primary" onClick={() => onEdit(record)}>
              {record.complete ? 'Edit Employee' : 'Complete Details'}
            </button>
          )}
        </>
      }
    >
      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {!record && !error && <Skeleton lines={8} />}
      {record && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={record.complete ? 'success' : 'warning'}>{record.complete ? 'Complete record' : `Incomplete – ${record.missingFields.length} missing`}</Badge>
            <Badge tone={record.status === 'active' ? 'success' : 'neutral'}>{record.status.replace(/_/g, ' ')}</Badge>
            <span className="text-xs text-ink-500">Created {formatDate(record.createdAt)} · Last updated {when(record.updatedAt)}</span>
          </div>
          {!record.complete && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Missing: {record.missingFields.map((k) => LABEL[k]).join(', ')}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {GROUPS.filter((g) => canManage || !g.keys.some((k) => SENSITIVE_FIELDS.includes(k))).map((g) => (
              <div key={g.title} className="rounded-lg border border-ink-200 p-3">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-500">{g.title}</p>
                <dl className="space-y-1.5">
                  {g.keys.map((k) => {
                    const v = valueOf(record, k);
                    return (
                      <div key={k} className="flex items-baseline justify-between gap-3 text-sm">
                        <dt className="text-ink-500">{LABEL[k]}</dt>
                        <dd className={v ? 'text-right font-medium text-ink-900' : 'text-right font-medium text-amber-700'}>
                          {v ?? 'Not provided'}
                          {k === 'location' && record.locationName ? <span className="ml-1 text-xs font-normal text-ink-500">({record.locationName})</span> : null}
                          {!v && record.importHints[k] ? <span className="block text-[11px] font-normal text-ink-500">file said "{record.importHints[k]}"</span> : null}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ))}
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold text-ink-800">Update history</p>
            {history.length === 0 ? (
              <p className="text-xs text-ink-500">No changes recorded yet. Changes made from this page and from Excel imports are listed here.</p>
            ) : (
              <div className="max-h-64 overflow-auto rounded-md border border-ink-200">
                <table className="table-base min-w-[560px] text-xs">
                  <thead className="sticky top-0 bg-white"><tr><th>When</th><th>By</th><th>Field</th><th>From</th><th>To</th><th>How</th></tr></thead>
                  <tbody>
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="whitespace-nowrap">{when(h.changedAt)}</td>
                        <td>{h.changedByName ?? '—'}</td>
                        <td>{h.fieldLabel}</td>
                        <td className="text-ink-500">{h.oldValue ?? <em>empty</em>}</td>
                        <td className="font-medium">{h.newValue ?? <em className="text-amber-700">cleared</em>}</td>
                        <td>{SOURCE[h.source] ?? h.source}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
