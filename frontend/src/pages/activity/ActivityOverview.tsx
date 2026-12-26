import React from 'react';
import { Avatar, PageHeader, StatCard } from '../../components/ui';
import { Icon } from '../../components/icons';
import { cx, formatDateTime } from '../../lib/format';
import type { PickerEmployee } from '../../lib/types';
import { formatMinutes, type Device, type SelfDashboard } from './activityTypes';

interface ActivityOverviewProps {
  self: SelfDashboard | null;
  selectedEmployeeId?: number | null;
  employees?: PickerEmployee[];
  canSwitchEmployee?: boolean;
  onSelectEmployee?: (id: number | null) => void;
  date: string;
  onDateChange: (date: string) => void;
  loading: boolean;
  busy: boolean;
  connected: boolean;
  onRefresh: () => void;
  onOpenForensic: () => void;
  onExport: () => void;
  // Monitoring controls
  deviceId: number | '';
  onDeviceIdChange: (id: number | '') => void;
  onRegisterDevice: () => void;
  onStartSession: () => void;
  onStopSession: () => void;
  onAcknowledgeConsent: () => void;
  onOpenPolicy: () => void;
  onRevokeDevice: (device: Device) => void;
  onSummaryCardClick?: (targetTab: string) => void;
}

export function ActivityOverview({
  self,
  selectedEmployeeId,
  employees = [],
  canSwitchEmployee = false,
  onSelectEmployee,
  date,
  onDateChange,
  loading,
  busy,
  connected,
  onRefresh,
  onOpenForensic,
  onExport,
  deviceId,
  onDeviceIdChange,
  onRegisterDevice,
  onStartSession,
  onStopSession,
  onAcknowledgeConsent,
  onOpenPolicy,
  onRevokeDevice,
  onSummaryCardClick,
}: ActivityOverviewProps) {
  const activeEmployeeName = self?.targetEmployee?.full_name ?? self?.daily?.employee?.full_name ?? 'My Activity';
  const activeEmployeeCode = self?.targetEmployee?.employee_code ?? self?.daily?.employee?.employee_code ?? 'EMP-AUTH';
  const activeDepartment = self?.targetEmployee?.department_name ?? self?.daily?.employee?.department_name ?? 'Store Operations';
  const activeDesignation = self?.targetEmployee?.designation_title ?? self?.daily?.employee?.designation_title ?? 'Employee';
  const activeLocation = self?.targetEmployee?.location_name ?? 'Belagavi Flagship Store';

  // Summary counts
  const activeMinutes = self?.daily?.activeMinutes ?? 0;
  const attendanceMinutes = self?.daily?.attendanceMinutes ?? 0;
  const tasksCompleted = self?.daily?.taskSummary?.completed ?? 0;
  const tasksPending = self?.daily?.taskSummary?.pending ?? 0;
  const issuesCount = self?.daily?.issues?.length ?? 0;
  const weeklyScore = self?.weekly?.[0]?.score ?? null;
  const weeklyGrade = self?.weekly?.[0]?.grade ?? null;

  return (
    <div className="space-y-5">
      {/* ------------------------------------------------------------ Enterprise Header */}
      <PageHeader title="Employee Activity & Work Session Monitoring" description="Work sessions, app use, the day's timeline and the weekly performance score." actions={
          <>
            <button
              type="button"
              className="btn-secondary"
              onClick={onRefresh}
              disabled={loading || busy}
              title="Refresh activity logs and metrics"
            >
              <Icon name="refresh" size={14} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              className="btn-secondary"
              onClick={onExport}
              title="Export employee activity report as CSV"
            >
              <Icon name="download" size={14} />
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              className="btn-primary"
              onClick={onOpenForensic}
              title="Generate forensic workstation audit dossier"
            >
              <Icon name="shield" size={14} />
              <span>Forensic Audit Dossier</span>
            </button>
          </>
        }>
              {/* Employee display: strictly their own user name */}
              <span className="inline-flex items-center gap-1.5 font-semibold text-ink-900">
                <Icon name="user" size={15} className="text-brand-600" />
                <span>{activeEmployeeName}</span>
                <span className="rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-mono text-ink-600 dark:bg-ink-800 dark:text-ink-300">
                  {activeEmployeeCode}
                </span>
              </span>

              {/* Department & Designation */}
              <span className="hidden sm:inline-flex items-center gap-1 text-ink-500">
                <span>{activeDesignation}</span>
                <span>·</span>
                <span>{activeDepartment}</span>
              </span>

              {/* Location */}
              <span className="inline-flex items-center gap-1.5 font-medium text-ink-700">
                <Icon name="building" size={15} className="text-ink-400" />
                {activeLocation}
              </span>

              {/* Date Input */}
              <label className="inline-flex items-center gap-1.5">
                <Icon name="calendar" size={15} className="text-ink-400" />
                <input
                  type="date"
                  className="h-8 rounded-md border border-ink-200 bg-surface px-2 text-xs font-medium text-ink-800 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                  value={date}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(event) => onDateChange(event.target.value)}
                  aria-label="Activity date"
                />
              </label>

              {/* Live Status indicator */}
              <span
                className={cx(
                  'inline-flex items-center gap-1.5 font-medium',
                  connected ? 'text-emerald-700' : 'text-amber-700',
                )}
                title={connected ? 'Real-time telemetry stream active' : 'Reconnecting to activity socket'}
              >
                <span className="relative flex h-2 w-2">
                  {connected && (
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                  )}
                  <span
                    className={cx(
                      'relative inline-flex h-2 w-2 rounded-full',
                      connected ? 'bg-emerald-500' : 'bg-amber-500',
                    )}
                  />
                </span>
                {connected ? 'Live Sync' : 'Reconnecting…'}
              </span>
      </PageHeader>

      {/* ------------------------------------------------------------ Monitoring Status Card */}
      {self && (
        <div className="card p-4">
          {!self.consent.acknowledged && (
            <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50/80 p-3.5 text-amber-900 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Icon name="alertTriangle" size={18} className="mt-0.5 text-amber-600 shrink-0" />
                <div>
                  <h2 className="text-xs font-bold uppercase tracking-wide">Monitoring Policy Acknowledgement Required</h2>
                  <p className="mt-0.5 text-xs text-amber-800 leading-relaxed">
                    Consent-based monitoring requires policy acknowledgment before work sessions can be recorded.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" className="btn-secondary btn-sm text-xs" onClick={onOpenPolicy}>
                  Read Policy
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm text-xs !bg-amber-700 hover:!bg-amber-800 text-white"
                  disabled={busy}
                  onClick={onAcknowledgeConsent}
                >
                  I Acknowledge
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3.5">
              <Avatar name={activeEmployeeName} size={48} />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900">Workstation Monitoring State</h2>
                  <span
                    className={cx(
                      'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold tracking-wide uppercase',
                      self.session
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-600 border border-slate-200',
                    )}
                  >
                    <span
                      className={cx(
                        'h-2 w-2 rounded-full',
                        self.session ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400',
                      )}
                    />
                    {self.session ? 'Monitoring Active' : 'Not Monitoring'}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 leading-normal break-words">
                  {self.session
                    ? `${self.session.deviceName} · Work session active since ${formatDateTime(self.session.startedAt)}`
                    : 'Monitoring runs strictly during active office attendance with an authorised desktop agent or browser extension.'}
                </p>
              </div>
            </div>

            {/* Monitoring session controls */}
            <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
              <select
                className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/30 min-w-[170px]"
                value={deviceId}
                onChange={(event) => onDeviceIdChange(event.target.value ? Number(event.target.value) : '')}
                aria-label="Monitoring device"
              >
                <option value="">Select registered device…</option>
                {self.devices
                  .filter((device) => device.status === 'active')
                  .map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.deviceName} ({device.osName})
                    </option>
                  ))}
              </select>

              <button
                type="button"
                className="btn-secondary h-9 px-3 text-xs whitespace-nowrap inline-flex items-center gap-1.5"
                disabled={busy}
                onClick={onRegisterDevice}
                title="Register this browser or desktop machine"
              >
                <Icon name="plus" size={14} />
                <span>Register Device</span>
              </button>

              {self.session ? (
                <button
                  type="button"
                  className="btn-danger h-9 px-3.5 text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5"
                  disabled={busy}
                  onClick={onStopSession}
                >
                  <Icon name="pause" size={14} />
                  <span>Stop Work Session</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary h-9 px-3.5 text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5"
                  disabled={busy || !self.consent.acknowledged}
                  onClick={onStartSession}
                >
                  <Icon name="play" size={14} />
                  <span>Start Work Session</span>
                </button>
              )}
            </div>
          </div>

          {/* Device pills */}
          {self.devices.length > 0 && (
            <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider shrink-0">
                Registered Devices:
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {self.devices.map((device) => (
                  <span
                    key={device.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 whitespace-nowrap shadow-2xs"
                  >
                    <Icon name="monitor" size={13} className="text-brand-600 shrink-0" />
                    <span className="font-semibold text-slate-800">{device.deviceName}</span>
                    <span className="text-[10px] text-slate-500 font-mono">({device.osName})</span>
                    <button
                      type="button"
                      className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-slate-400 hover:bg-rose-100 hover:text-rose-600 transition-colors cursor-pointer"
                      aria-label={`Revoke ${device.deviceName}`}
                      onClick={() => onRevokeDevice(device)}
                      title="Revoke device"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------------ 6 Metric Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Active time" value={formatMinutes(activeMinutes)} hint="Active application work" icon={<Icon name="activity" size={18} />} onClick={() => onSummaryCardClick?.('today')} />
        <StatCard label="Attendance" value={formatMinutes(attendanceMinutes)} hint={`Break: ${self?.daily?.breakMinutes ?? 0}m`} tone="success" icon={<Icon name="clock" size={18} />} onClick={() => onSummaryCardClick?.('timeline')} />
        <StatCard label="Tasks completed" value={tasksCompleted} hint="Store SOP tasks done" tone="success" icon={<Icon name="checkCircle" size={18} />} onClick={() => onSummaryCardClick?.('today')} />
        <StatCard label="Pending tasks" value={tasksPending} hint="Still to be done" tone="warning" icon={<Icon name="tasks" size={18} />} onClick={() => onSummaryCardClick?.('today')} />
        <StatCard label="Technical issues" value={issuesCount} hint={`${self?.daily?.tickets?.length ?? 0} tickets raised`} tone={issuesCount > 0 ? 'danger' : 'neutral'} icon={<Icon name="ticket" size={18} />} onClick={() => onSummaryCardClick?.('today')} />
        <StatCard label="Weekly score" value={weeklyScore !== null ? `${weeklyScore}/100` : '—'} hint={weeklyGrade ? `Grade ${weeklyGrade}` : self?.weekly?.[0] ? 'Preliminary calculation' : 'Not calculated yet'} icon={<Icon name="kpi" size={18} />} onClick={() => onSummaryCardClick?.('weekly')} />
      </div>
    </div>
  );
}
