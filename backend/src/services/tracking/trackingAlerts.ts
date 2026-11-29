import { execute, query, queryOne } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { parseUtc } from '../../lib/dates.js';
import type { AuthUser } from '../AuthService.js';
import { emitTracking, trackingAudit } from './trackingAudit.js';

/**
 * Persisted tracking alerts. Each alert is opened by a real recorded condition (heartbeat
 * lost, uploads failing, an unusually long open session) and resolved automatically when
 * the condition clears. One open alert per dedupe key; history is kept for review.
 */
export type AlertKind = 'device_offline' | 'sync_failure' | 'long_session';
export type AlertSeverity = 'critical' | 'warning' | 'info';

const iso = (value: unknown) => (value ? parseUtc(String(value))?.toISOString() ?? null : null);

/** Opens (or refreshes) an alert. Returns true when a new alert was opened. */
export async function openAlert(input: {
  employeeId: number; deviceId: number | null; kind: AlertKind; severity: AlertSeverity; message: string; key: string; openedAt?: Date;
}): Promise<boolean> {
  const dedupe = `${input.kind}:${input.key}`.slice(0, 120);
  try {
    const existing = await queryOne<{ id: number; resolved_at: string | null }>('SELECT id, resolved_at FROM tracking_alerts WHERE dedupe_key = ?', [dedupe]);
    if (existing && !existing.resolved_at) {
      await execute('UPDATE tracking_alerts SET last_seen_at = NOW(3), message = ? WHERE id = ?', [input.message.slice(0, 500), existing.id]);
      return false;
    }
    if (existing) {
      // Re-opened condition: archive the old row under a unique key and start a fresh alert.
      await execute('UPDATE tracking_alerts SET dedupe_key = ? WHERE id = ?', [`${dedupe.slice(0, 100)}#${existing.id}`, existing.id]);
    }
    await execute(
      `INSERT INTO tracking_alerts (employee_id, device_id, kind, severity, message, dedupe_key, opened_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(3))`,
      [input.employeeId, input.deviceId, input.kind, input.severity, input.message.slice(0, 500), dedupe,
        (input.openedAt ?? new Date()).toISOString().slice(0, 23).replace('T', ' ')],
    );
    void emitTracking(input.employeeId, 'tracking:alert', { kind: input.kind, severity: input.severity, deviceId: input.deviceId, message: input.message });
    return true;
  } catch (error) {
    // Alerts must never break tracking (e.g. migration 062 not yet applied).
    console.error('[tracking] alert write failed', (error as Error).message);
    return false;
  }
}

/** Resolves open alerts of a kind for a key (e.g. a device reconnected). */
export async function resolveAlerts(kind: AlertKind, key: string, resolution: string): Promise<void> {
  try {
    await execute(
      'UPDATE tracking_alerts SET resolved_at = NOW(3), resolution = ? WHERE dedupe_key = ? AND resolved_at IS NULL',
      [resolution.slice(0, 200), `${kind}:${key}`.slice(0, 120)],
    );
  } catch (error) {
    console.error('[tracking] alert resolve failed', (error as Error).message);
  }
}

/** Alert history (open first, then most recent) within the viewer's employee scope. */
export async function alertHistory(scope: number[] | null, days = 7) {
  if (scope !== null && scope.length === 0) return [];
  const where = scope === null ? '' : `AND a.employee_id IN (${scope.map(() => '?').join(',')})`;
  const rows = await query<Record<string, unknown>>(
    `SELECT a.id, a.employee_id, a.device_id, a.kind, a.severity, a.message, a.opened_at, a.last_seen_at, a.resolved_at, a.resolution,
            a.acknowledged_at, ack.full_name AS acknowledged_by_name, e.full_name, e.employee_code, l.code AS location_code, d.device_name
     FROM tracking_alerts a
     JOIN employees e ON e.id = a.employee_id
     LEFT JOIN locations l ON l.id = e.location_id
     LEFT JOIN employee_devices d ON d.id = a.device_id
     LEFT JOIN employees ack ON ack.id = a.acknowledged_by
     WHERE (a.resolved_at IS NULL OR a.opened_at >= DATE_SUB(NOW(3), INTERVAL ${Math.max(1, Math.min(90, Math.floor(days)))} DAY)) ${where}
     ORDER BY a.resolved_at IS NULL DESC, a.opened_at DESC
     LIMIT 300`,
    scope ?? [],
  ).catch(() => []);
  return rows.map((row) => ({
    id: Number(row.id),
    employeeId: Number(row.employee_id),
    employeeName: String(row.full_name),
    employeeCode: String(row.employee_code),
    locationCode: (row.location_code as string | null) ?? null,
    deviceId: row.device_id ? Number(row.device_id) : null,
    deviceName: (row.device_name as string | null) ?? null,
    kind: String(row.kind),
    severity: String(row.severity) as AlertSeverity,
    message: String(row.message),
    openedAt: iso(row.opened_at),
    lastSeenAt: iso(row.last_seen_at),
    resolvedAt: iso(row.resolved_at),
    resolution: (row.resolution as string | null) ?? null,
    acknowledgedAt: iso(row.acknowledged_at),
    acknowledgedBy: (row.acknowledged_by_name as string | null) ?? null,
  }));
}

/** Marks an alert as acknowledged by a viewer who may see that employee. Audited. */
export async function acknowledgeAlert(user: AuthUser, alertId: number, scope: number[] | null, ip?: string) {
  const row = await queryOne<{ id: number; employee_id: number; acknowledged_at: string | null }>(
    'SELECT id, employee_id, acknowledged_at FROM tracking_alerts WHERE id = ?', [alertId],
  );
  if (!row || (scope !== null && !scope.includes(Number(row.employee_id)))) throw ApiError.notFound('Alert not found.');
  if (!row.acknowledged_at) {
    await execute('UPDATE tracking_alerts SET acknowledged_at = NOW(3), acknowledged_by = ? WHERE id = ? AND acknowledged_at IS NULL', [user.id, alertId]);
    await trackingAudit(user.id, 'tracking.alert_acknowledged', Number(row.employee_id), 'tracking_alert', alertId, {}, ip);
  }
  return { ok: true };
}
