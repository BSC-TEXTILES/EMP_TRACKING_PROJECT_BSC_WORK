import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Badge, EmptyState, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { formatDateTime, titleize } from '../../lib/format';

export interface RoleAuditLogItem {
  id: number;
  action: string;
  module: string | null;
  details: string | null;
  ip: string | null;
  createdAt: string;
  actorName: string | null;
  actorCode: string | null;
  roleName: string | null;
  roleSlug: string | null;
  employeeName: string | null;
  employeeCode: string | null;
}

function actionTone(action: string): string {
  if (action.includes('deleted') || action.includes('removed')) return 'danger';
  if (action.includes('created') || action.includes('added')) return 'success';
  if (action.includes('updated') || action.includes('changed') || action.includes('permissions')) return 'brand';
  return 'neutral';
}

function prettyDetails(raw: string | null): string {
  if (!raw) return '—';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return Object.entries(parsed as Record<string, unknown>)
        .map(([key, value]) => {
          const label = titleize(key.replace(/([a-z])([A-Z])/g, '$1 $2'));
          const text = typeof value === 'string' ? value : JSON.stringify(value);
          return `${label}: ${text}`;
        })
        .join(' · ');
    }
    return String(parsed);
  } catch {
    return raw;
  }
}

function DetailCell({ raw }: { raw: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const text = prettyDetails(raw);
  if (!raw) return <span className="text-ink-400">—</span>;
  const long = text.length > 96;
  return (
    <div className="max-w-xs">
      <p className={expanded ? 'break-words font-mono text-[11px] text-ink-700' : 'truncate font-mono text-[11px] text-ink-700'} title={text}>
        {text}
      </p>
      {long && (
        <button
          type="button"
          className="mt-0.5 text-[11px] font-medium text-brand-700 hover:underline"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
        >
          {expanded ? 'Show less' : 'Show full details'}
        </button>
      )}
    </div>
  );
}

export function RoleAuditPanel() {
  const [logs, setLogs] = useState<RoleAuditLogItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [loadKey, setLoadKey] = useState(0);
  const seqRef = useRef(0);

  const load = useCallback(() => setLoadKey((key) => key + 1), []);

  useEffect(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    api
      .get<{ logs: RoleAuditLogItem[] }>('/employees/roles/audit-logs')
      .then((res) => {
        if (seq !== seqRef.current) return;
        setLogs(res.logs ?? []);
        setError('');
      })
      .catch((caught) => {
        if (seq !== seqRef.current) return;
        setError(errorMessage(caught));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [loadKey]);

  const filtered = useMemo(() => {
    const list = logs ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return list;
    return list.filter((log) =>
      [
        log.createdAt,
        log.actorName,
        log.actorCode,
        log.action,
        log.module,
        log.roleName,
        log.roleSlug,
        log.employeeName,
        log.employeeCode,
        log.details,
        log.ip,
      ].some((value) => (value ?? '').toLowerCase().includes(term)),
    );
  }, [logs, search]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink-800">Role &amp; permission audit trail</h3>
          <p className="mt-0.5 text-xs text-ink-500">
            The latest {logs?.length ?? 0} role and permission changes across the workspace, newest first.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Icon name="search" size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
            <input
              type="search"
              className="input h-9 w-56 py-1 pl-8 text-xs"
              placeholder="Search audit trail…"
              aria-label="Search role audit trail"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={load}
            disabled={loading}
            aria-label="Refresh role audit trail"
          >
            <Icon name="refresh" size={14} className={loading ? 'animate-spin' : undefined} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {loading && logs === null ? (
        <div className="rounded-lg border border-ink-200 p-4">
          <Skeleton lines={6} />
        </div>
      ) : error && logs === null ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-700">
          <span className="flex items-start gap-2">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
            <span>Couldn&apos;t load the audit trail: {error}</span>
          </span>
          <button type="button" className="btn-secondary btn-sm" onClick={load} disabled={loading}>
            Retry
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <span>Couldn&apos;t refresh the audit trail: {error}. Showing previously loaded records.</span>
              <button type="button" className="btn-secondary btn-sm" onClick={load} disabled={loading}>
                Retry
              </button>
            </div>
          )}

          {(logs ?? []).length === 0 ? (
            <EmptyState
              title="No role changes recorded yet"
              description="Role creations, permission updates, location assignments and deletions will appear here."
              action={
                <button type="button" className="btn-secondary btn-sm" onClick={load} disabled={loading}>
                  <Icon name="refresh" size={14} />
                  Refresh
                </button>
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No audit entries match your search"
              description={`Nothing matched “${search.trim()}”. Try a role name, actor, action or module.`}
              action={
                <button type="button" className="btn-secondary btn-sm" onClick={() => setSearch('')}>
                  Clear search
                </button>
              }
            />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-ink-200">
              <table className="table-base text-xs">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Module</th>
                    <th>Role</th>
                    <th>Target</th>
                    <th>Details</th>
                    <th>IP</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((log) => (
                    <tr key={log.id}>
                      <td className="whitespace-nowrap tabular-nums">{formatDateTime(log.createdAt)}</td>
                      <td>
                        {log.actorName ? (
                          <>
                            <p className="font-medium text-ink-800">{log.actorName}</p>
                            {log.actorCode && <p className="font-mono text-[11px] text-ink-400">{log.actorCode}</p>}
                          </>
                        ) : (
                          <span className="text-ink-400">System</span>
                        )}
                      </td>
                      <td>
                        <Badge tone={actionTone(log.action)}>{titleize(log.action.replace(/[._]+/g, ' '))}</Badge>
                      </td>
                      <td>{log.module ? titleize(log.module) : '—'}</td>
                      <td>
                        {log.roleName ? (
                          <>
                            <p className="font-medium text-ink-800">{log.roleName}</p>
                            {log.roleSlug && <p className="font-mono text-[11px] text-ink-400">{log.roleSlug}</p>}
                          </>
                        ) : (
                          <span className="text-ink-400">—</span>
                        )}
                      </td>
                      <td>
                        {log.employeeName ? (
                          <>
                            <p className="font-medium text-ink-800">{log.employeeName}</p>
                            {log.employeeCode && <p className="font-mono text-[11px] text-ink-400">{log.employeeCode}</p>}
                          </>
                        ) : (
                          <span className="text-ink-400">—</span>
                        )}
                      </td>
                      <td>
                        <DetailCell raw={log.details} />
                      </td>
                      <td className="whitespace-nowrap font-mono text-[11px] text-ink-500">{log.ip ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default RoleAuditPanel;
