import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { query } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { allowedLocationIds, assertEmployeeAccess } from '../../lib/scope.js';
import { dayBounds, formatDateDDMMYYYY, formatDateTime24, formatTime24, localDate } from '../../lib/dates.js';
import type { AuthUser } from '../AuthService.js';
import { TrackingConfig, type TrackingSettings } from './TrackingConfig.js';
import { buildDay, canSeeOthers, dateList, dayStats, deviceLive, devicesByEmployee, employeeLiveStatus, sessionsOverlapping, trackingScope, validRange } from './TrackingQueryService.js';
import { trackingAudit } from './trackingAudit.js';

const TZ = 'Asia/Kolkata';
const MAX_EMPLOYEE_DAYS = 2500;

/** DD-MM-YYYY HH:mm:ss (24-hour, IST) — identical to the dashboard. */
function fmtDateTime(value: string | null | undefined): string {
  return value ? formatDateTime24(value) : '';
}
/** HH:mm:ss (24-hour, IST). Prefixed with the date when it falls on another day than `onDate`. */
function fmtTime(value: string | null | undefined, onDate?: string): string {
  if (!value) return '';
  if (onDate && localDate(new Date(value)) !== onDate) return formatDateTime24(value);
  return formatTime24(value);
}
const fmtDate = (date: string) => formatDateDDMMYYYY(date);
export function fmtDuration(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h} Hours ${m} Minutes`;
  if (h > 0) return `${h} Hours`;
  return `${m} Minutes`;
}

export interface ReportRequest {
  format: 'xlsx' | 'pdf';
  from: string;
  to: string;
  employeeId?: number;
  location?: string;
}

type Day = Awaited<ReturnType<typeof buildDay>>;
interface EmployeeReport {
  id: number;
  code: string;
  name: string;
  location: string;
  locationCode: string;
  department: string;
  designation: string;
  settings: TrackingSettings;
  status: string;
  devices: ReturnType<typeof deviceLive>[];
  deviceRows: Record<string, unknown>[];
  days: { date: string; day: Day | null }[];
  syncFailures: { batchId: string; device: string; events: number; accepted: number; duplicates: number; rejected: number; attempts: number; receivedAt: string }[];
}

async function collect(user: AuthUser, request: ReportRequest): Promise<{ employees: EmployeeReport[]; scopeLabel: string }> {
  const { from, to } = validRange(request.from, request.to, 31);
  let ids: number[];
  let scopeLabel: string;
  if (request.employeeId) {
    await assertEmployeeAccess(user, request.employeeId, 'activity');
    ids = [request.employeeId];
    scopeLabel = 'Individual employee';
  } else {
    if (!canSeeOthers(user)) throw ApiError.forbidden('You can only download your own activity report.');
    const scope = await trackingScope(user);
    const params: unknown[] = [];
    let where = "e.status = 'active'";
    if (scope !== null) {
      if (scope.length === 0) return { employees: [], scopeLabel: 'No employees' };
      where += ` AND e.id IN (${scope.map(() => '?').join(',')})`;
      params.push(...scope);
    }
    const code = (request.location ?? 'all').toUpperCase();
    if (code !== 'ALL') {
      const allowed = await allowedLocationIds(user);
      const loc = await query<{ id: number }>('SELECT id FROM locations WHERE code = ?', [code]);
      if (!loc.length) throw ApiError.badRequest('Unknown location.');
      if (allowed !== null && !allowed.includes(Number(loc[0].id))) throw ApiError.forbidden('That location is outside your access.');
      where += ' AND e.location_id = ?';
      params.push(Number(loc[0].id));
      scopeLabel = `Location ${code}`;
    } else {
      scopeLabel = 'All permitted locations';
    }
    ids = (await query<{ id: number }>(`SELECT e.id FROM employees e WHERE ${where} ORDER BY e.full_name`, params)).map((r) => Number(r.id));
  }
  const dates = dateList(from, to);
  if (ids.length * dates.length > MAX_EMPLOYEE_DAYS) {
    throw ApiError.badRequest(`This report would cover ${ids.length * dates.length} employee-days. Narrow the location or date range (limit ${MAX_EMPLOYEE_DAYS}).`);
  }
  if (ids.length === 0) return { employees: [], scopeLabel };
  const info = await query<Record<string, unknown>>(
    `SELECT e.id, e.employee_code, e.full_name, e.location_id, l.code AS location_code, l.name AS location_name, dp.name AS department_name, dg.title AS designation_title
     FROM employees e LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN departments dp ON dp.id = e.department_id
     LEFT JOIN designations dg ON dg.id = e.designation_id
     WHERE e.id IN (${ids.map(() => '?').join(',')}) ORDER BY FIELD(l.code,'BEL','DAV','SHI','HQ'), e.full_name`,
    ids,
  );
  const [stats, devices] = await Promise.all([dayStats(ids, from, to), devicesByEmployee(ids, true)]);
  // Days on which a session was open (even without uploaded activity) are reported too.
  const sessionDays = new Set<string>();
  for (const date of dates) {
    for (const [id] of await sessionsOverlapping(ids, date)) sessionDays.add(`${id}|${date}`);
  }
  const syncRows = await query<Record<string, unknown>>(
    `SELECT b.employee_id, b.batch_id, d.device_name, b.event_count, b.accepted, b.duplicates, b.rejected, b.attempts, b.received_at
     FROM tracking_sync_batches b JOIN employee_devices d ON d.id = b.device_id
     WHERE b.received_at >= ? AND b.received_at < ? AND (b.rejected > 0 OR b.attempts > 1)
       AND b.employee_id IN (${ids.map(() => '?').join(',')})
     ORDER BY b.received_at`,
    [dayBounds(from).start, dayBounds(to).end, ...ids],
  ).catch(() => []);
  const employees: EmployeeReport[] = [];
  for (const row of info) {
    const id = Number(row.id);
    const settings = await TrackingConfig.forLocation(row.location_id ? Number(row.location_id) : null);
    const deviceRows = devices.get(id) ?? [];
    const live = deviceRows.filter((d) => d.status === 'active').map((d) => deviceLive(d, settings));
    const days: EmployeeReport['days'] = [];
    for (const date of dates) {
      // Days with no recorded activity are still listed so missing data is visible.
      const hasDay = stats.get(id)?.has(date) || sessionDays.has(`${id}|${date}`);
      days.push({ date, day: hasDay ? await buildDay(id, date, settings) : null });
    }
    employees.push({
      id,
      code: String(row.employee_code),
      name: String(row.full_name),
      location: String(row.location_name ?? ''),
      locationCode: String(row.location_code ?? ''),
      department: String(row.department_name ?? ''),
      designation: String(row.designation_title ?? ''),
      settings,
      status: employeeLiveStatus(live, settings).status,
      devices: deviceRows.map((d) => deviceLive(d, settings)),
      deviceRows,
      days,
      syncFailures: syncRows.filter((r) => Number(r.employee_id) === id).map((r) => ({
        batchId: String(r.batch_id), device: String(r.device_name ?? ''), events: Number(r.event_count ?? 0), accepted: Number(r.accepted ?? 0),
        duplicates: Number(r.duplicates ?? 0), rejected: Number(r.rejected ?? 0), attempts: Number(r.attempts ?? 1), receivedAt: String(r.received_at ?? ''),
      })),
    });
  }
  return { employees, scopeLabel };
}

/** Logout cell: only a recorded logout shows a time; other states are named, never invented. */
function logoutText(s: Day['summary'] | undefined, date: string): string {
  if (!s) return '';
  switch (s.logoutState) {
    case 'logged_out': return fmtTime(s.lastLogoutAt, date);
    case 'logged_in': return 'Currently logged in';
    case 'continued': return 'Session continued past midnight';
    case 'disconnected': return `Disconnected (last seen ${fmtTime(s.disconnectedAt, date)})`;
    default: return '';
  }
}
function sessionEndText(x: Day['sessions'][number], date: string): string {
  if (x.open) return 'Currently logged in';
  if (x.disconnected) return `Disconnected (last seen ${fmtTime(x.endedAt, date)})`;
  return fmtTime(x.endedAt, date);
}
const loginText = (s: Day['summary'] | undefined, date: string) => (s?.firstLoginAt ? fmtTime(s.firstLoginAt, date) : '');

const STATUS_LABEL: Record<string, string> = {
  active: 'Active', idle: 'Idle', locked: 'Locked', offline: 'Offline', not_installed: 'Agent not installed', disabled: 'Tracking disabled',
};

export const TrackingReportService = {
  async generate(user: AuthUser, request: ReportRequest, ip?: string): Promise<{ buffer: Buffer; filename: string; mimeType: string }> {
    const { employees, scopeLabel } = await collect(user, request);
    const { from, to } = validRange(request.from, request.to, 31);
    const stamp = from === to ? from : `${from}_to_${to}`;
    const subject = request.employeeId && employees[0] ? employees[0].code : (request.location ?? 'all').toUpperCase();
    const base = `activity-report-${subject}-${stamp}`.replace(/[^A-Za-z0-9_.-]/g, '-');
    await trackingAudit(user.id, 'tracking.report_exported', request.employeeId ?? null, 'tracking_report', null, {
      format: request.format, from, to, location: request.location ?? null, employees: employees.length,
    }, ip);
    if (request.format === 'pdf') {
      return { buffer: await pdf(employees, { from, to, scopeLabel, generatedBy: user.fullName }), filename: `${base}.pdf`, mimeType: 'application/pdf' };
    }
    return {
      buffer: await excel(employees, { from, to, scopeLabel, generatedBy: user.fullName }),
      filename: `${base}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  },
};

interface Meta { from: string; to: string; scopeLabel: string; generatedBy: string }

async function excel(employees: EmployeeReport[], meta: Meta): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = 'BSC Textiles HRMS';
  book.created = new Date();
  const header = (sheet: ExcelJS.Worksheet, columns: { header: string; key: string; width: number }[]) => {
    sheet.columns = columns;
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  };

  const about = book.addWorksheet('Report');
  about.columns = [{ width: 28 }, { width: 70 }];
  const aboutRows: [string, string][] = [
    ['Report', 'Employee Activity Tracking Report'],
    ['Organisation', 'BSC Textiles HRMS'],
    ['Scope', meta.scopeLabel],
    ['Date range', meta.from === meta.to ? fmtDate(meta.from) : `${fmtDate(meta.from)} to ${fmtDate(meta.to)}`],
    ['Employees', String(employees.length)],
    ['Generated by', meta.generatedBy],
    ['Generated at', `${fmtDateTime(new Date().toISOString())} (Asia/Kolkata)`],
    ['Time zone', 'All times are Asia/Kolkata (IST), 24-hour HH:mm:ss; dates are DD-MM-YYYY. Data is stored in UTC.'],
    ['Data basis', 'Only activity observed by the registered tracking agent is reported. Total = Active + Idle (idle includes locked-screen time). "Untracked" time means the device was asleep, offline or the agent was not running; it is never estimated. A logout time is shown only when the agent recorded a logout; a lost heartbeat is reported as "Disconnected".'],
  ];
  for (const [k, v] of aboutRows) {
    const r = about.addRow([k, v]);
    r.getCell(1).font = { bold: true };
    r.getCell(2).alignment = { wrapText: true, vertical: 'top' };
  }

  const summary = book.addWorksheet('Daily Summary');
  header(summary, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 },
    { header: 'Location', key: 'loc', width: 10 }, { header: 'Department', key: 'dept', width: 18 }, { header: 'Date', key: 'date', width: 12 },
    { header: 'Login Time', key: 'first', width: 20 }, { header: 'Logout Time', key: 'last', width: 30 },
    { header: 'Total Duration', key: 'total', width: 16 }, { header: 'Active Time', key: 'active', width: 16 }, { header: 'Idle Time (incl. locked)', key: 'idle', width: 20 },
    { header: 'of which Locked', key: 'locked', width: 15 }, { header: 'Signed-in Span', key: 'session', width: 16 }, { header: 'Untracked (offline)', key: 'offline', width: 18 },
    { header: 'Data Completeness %', key: 'complete', width: 19 }, { header: 'Sessions', key: 'sessions', width: 10 },
    { header: 'Total (seconds)', key: 'totalS', width: 15 }, { header: 'Active (seconds)', key: 'activeS', width: 15 }, { header: 'Idle (seconds)', key: 'idleS', width: 14 }, { header: 'Note', key: 'note', width: 34 },
  ]);
  const apps = book.addWorksheet('Applications');
  header(apps, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 }, { header: 'Date', key: 'date', width: 12 },
    { header: 'Application', key: 'app', width: 32 }, { header: 'First Used', key: 'first', width: 12 }, { header: 'Last Used', key: 'last', width: 12 },
    { header: 'Active Duration', key: 'active', width: 15 }, { header: 'Idle in App', key: 'idle', width: 12 }, { header: 'Active (seconds)', key: 'activeS', width: 15 },
  ]);
  const sites = book.addWorksheet('Websites');
  header(sites, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 }, { header: 'Date', key: 'date', width: 12 },
    { header: 'Browser', key: 'browser', width: 16 }, { header: 'Website Domain', key: 'domain', width: 32 }, { header: 'First Visited', key: 'first', width: 13 },
    { header: 'Last Visited', key: 'last', width: 13 }, { header: 'Active Duration', key: 'active', width: 15 }, { header: 'Visits', key: 'visits', width: 8 },
  ]);
  const sessionsSheet = book.addWorksheet('Sessions');
  header(sessionsSheet, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 }, { header: 'Date', key: 'date', width: 12 },
    { header: 'Device', key: 'device', width: 22 }, { header: 'Login', key: 'start', width: 20 }, { header: 'Logout', key: 'end', width: 30 },
    { header: 'Duration', key: 'dur', width: 16 }, { header: 'End Reason', key: 'reason', width: 22 },
  ]);
  const gapsSheet = book.addWorksheet('Missing Data');
  header(gapsSheet, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 }, { header: 'Date', key: 'date', width: 12 },
    { header: 'From', key: 'from', width: 12 }, { header: 'To', key: 'to', width: 12 }, { header: 'Duration', key: 'dur', width: 12 }, { header: 'Reason', key: 'reason', width: 34 },
  ]);
  const syncSheet = book.addWorksheet('Sync Failures');
  header(syncSheet, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 }, { header: 'Device', key: 'device', width: 22 },
    { header: 'Received', key: 'at', width: 20 }, { header: 'Batch', key: 'batch', width: 28 }, { header: 'Events', key: 'events', width: 8 },
    { header: 'Accepted', key: 'accepted', width: 9 }, { header: 'Duplicates', key: 'dups', width: 10 }, { header: 'Rejected', key: 'rejected', width: 9 }, { header: 'Attempts', key: 'attempts', width: 9 },
  ]);
  const devicesSheet = book.addWorksheet('Devices');
  header(devicesSheet, [
    { header: 'Employee ID', key: 'code', width: 14 }, { header: 'Employee Name', key: 'name', width: 26 }, { header: 'Location', key: 'loc', width: 10 },
    { header: 'Device', key: 'device', width: 22 }, { header: 'OS', key: 'os', width: 20 }, { header: 'Agent Version', key: 'ver', width: 13 },
    { header: 'Registration', key: 'reg', width: 13 }, { header: 'Enrolled', key: 'enrolled', width: 20 }, { header: 'Last Heartbeat', key: 'hb', width: 20 },
    { header: 'Last Sync', key: 'sync', width: 20 }, { header: 'Pending Events', key: 'pending', width: 14 }, { header: 'Connection Failures', key: 'fail', width: 18 },
    { header: 'Current Tracking Status', key: 'status', width: 22 }, { header: 'Sync Problem', key: 'syncErr', width: 34 },
  ]);

  for (const e of employees) {
    for (const { date, day } of e.days) {
      const s = day?.summary;
      const dd = fmtDate(date);
      summary.addRow({
        code: e.code, name: e.name, loc: e.locationCode, dept: e.department, date: dd,
        first: loginText(s, date), last: logoutText(s, date),
        total: s ? fmtDuration(s.totalSeconds) : '', active: s ? fmtDuration(s.activeSeconds) : '', idle: s ? fmtDuration(s.idleSeconds) : '',
        locked: s ? fmtDuration(s.lockedSeconds) : '', session: s ? fmtDuration(s.sessionSeconds) : '', offline: s ? fmtDuration(s.offlineSeconds) : '',
        complete: s?.completenessPercent ?? '', sessions: s?.sessionCount ?? 0, totalS: s?.totalSeconds ?? '', activeS: s?.activeSeconds ?? '', idleS: s?.idleSeconds ?? '',
        note: !day ? (e.status === 'not_installed' ? 'Tracking agent not installed' : 'No tracking data recorded') : s?.live ? 'Includes live time since the last upload' : '',
      });
      if (!day) continue;
      for (const a of day.applications) apps.addRow({ code: e.code, name: e.name, date: dd, app: a.app, first: fmtTime(a.firstUsedAt), last: fmtTime(a.lastUsedAt), active: fmtDuration(a.activeSeconds), idle: fmtDuration(a.idleSeconds), activeS: a.activeSeconds });
      for (const w of day.websites) sites.addRow({ code: e.code, name: e.name, date: dd, browser: w.browser, domain: w.domain, first: fmtTime(w.firstVisitedAt), last: fmtTime(w.lastVisitedAt), active: fmtDuration(w.activeSeconds), visits: w.visits });
      for (const x of day.sessions) sessionsSheet.addRow({ code: e.code, name: e.name, date: dd, device: x.device, start: fmtTime(x.startedAt, date), end: sessionEndText(x, date), dur: fmtDuration(x.seconds), reason: (x.endReason ?? '').replace(/_/g, ' ') });
      for (const g of day.gaps) gapsSheet.addRow({ code: e.code, name: e.name, date: dd, from: fmtTime(g.start), to: fmtTime(g.end), dur: fmtDuration(g.seconds), reason: g.reason });
    }
    for (const f of e.syncFailures) {
      syncSheet.addRow({ code: e.code, name: e.name, device: f.device, at: fmtDateTime(f.receivedAt), batch: f.batchId, events: f.events, accepted: f.accepted, dups: f.duplicates, rejected: f.rejected, attempts: f.attempts });
    }
    if (e.devices.length === 0) {
      devicesSheet.addRow({ code: e.code, name: e.name, loc: e.locationCode, device: 'No device registered', status: STATUS_LABEL[e.status] ?? e.status });
    }
    for (const [index, d] of e.devices.entries()) {
      devicesSheet.addRow({
        code: e.code, name: e.name, loc: e.locationCode, device: d.deviceName, os: [d.osName, d.osVersion].filter(Boolean).join(' '),
        ver: d.agentVersion ?? '', reg: String(e.deviceRows[index]?.status ?? ''), enrolled: fmtDateTime(d.enrolledAt), hb: fmtDateTime(d.lastHeartbeatAt),
        sync: fmtDateTime(d.lastSyncAt), pending: d.pendingEvents, fail: d.connectionFailures,
        status: e.deviceRows[index]?.status === 'active' ? (d.online ? 'Connected' : 'Offline') : 'Revoked', syncErr: d.syncError ?? '',
      });
    }
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function pdf(employees: EmployeeReport[], meta: Meta): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true, info: { Title: 'Employee Activity Tracking Report', Author: 'BSC Textiles HRMS' } });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 64;
  const BRAND = '#1F3A5F';

  const ensure = (height: number) => { if (doc.y + height > doc.page.height - 48) doc.addPage(); };
  const table = (headers: string[], widths: number[], rows: string[][]) => {
    const total = widths.reduce((a, b) => a + b, 0);
    const scaled = widths.map((w) => (w / total) * width);
    const drawHeader = () => {
      ensure(40);
      const y = doc.y;
      doc.rect(32, y, width, 16).fill(BRAND);
      let x = 32;
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      headers.forEach((h, i) => { doc.text(h, x + 3, y + 4, { width: scaled[i] - 6, lineBreak: false, ellipsis: true }); x += scaled[i]; });
      doc.y = y + 16;
    };
    drawHeader();
    doc.font('Helvetica').fontSize(7.5).fillColor('#222222');
    rows.forEach((row, index) => {
      if (doc.y + 14 > doc.page.height - 48) { doc.addPage(); drawHeader(); doc.font('Helvetica').fontSize(7.5).fillColor('#222222'); }
      const y = doc.y;
      if (index % 2 === 1) doc.rect(32, y, width, 14).fill('#F2F5F9');
      doc.fillColor('#222222');
      let x = 32;
      row.forEach((cell, i) => { doc.text(cell ?? '', x + 3, y + 3.5, { width: scaled[i] - 6, lineBreak: false, ellipsis: true }); x += scaled[i]; });
      doc.y = y + 14;
    });
    doc.moveDown(0.6);
  };
  const heading = (text: string, size = 11) => { ensure(30); doc.x = 32; doc.font('Helvetica-Bold').fontSize(size).fillColor(BRAND).text(text, 32, doc.y, { width }); doc.moveDown(0.25); };

  doc.font('Helvetica-Bold').fontSize(16).fillColor(BRAND).text('BSC Textiles HRMS — Employee Activity Tracking Report', 32, 32, { width });
  doc.font('Helvetica').fontSize(9).fillColor('#444444')
    .text(`Scope: ${meta.scopeLabel}   ·   Range: ${meta.from === meta.to ? fmtDate(meta.from) : `${fmtDate(meta.from)} to ${fmtDate(meta.to)}`}   ·   Employees: ${employees.length}`, { width })
    .text(`Generated ${fmtDateTime(new Date().toISOString())} IST by ${meta.generatedBy}. Times are IST, 24-hour. Only activity observed by registered tracking agents is shown; Total = Active + Idle (idle includes locked); untracked time is reported as such and never estimated.`, { width });
  doc.moveDown(0.8);

  if (employees.length === 0) {
    doc.font('Helvetica').fontSize(10).fillColor('#222222').text('No employees match this report scope.');
  }

  if (employees.length > 1) {
    heading('Overview');
    table(
      ['Employee ID', 'Name', 'Loc', 'Days with data', 'Total', 'Active', 'Idle (incl. locked)', 'Untracked', 'Status now'],
      [10, 22, 6, 10, 10, 10, 11, 9, 14],
      employees.map((e) => {
        const ds = e.days.filter((d) => d.day);
        const sum = (k: 'totalSeconds' | 'activeSeconds' | 'idleSeconds' | 'offlineSeconds') => ds.reduce((a, d) => a + (d.day!.summary[k] ?? 0), 0);
        return [e.code, e.name, e.locationCode, `${ds.length}/${e.days.length}`, fmtDuration(sum('totalSeconds')), fmtDuration(sum('activeSeconds')), fmtDuration(sum('idleSeconds')), fmtDuration(sum('offlineSeconds')), STATUS_LABEL[e.status] ?? e.status];
      }),
    );
  }

  for (const e of employees) {
    if (employees.length > 1) doc.addPage();
    heading(`${e.name} (${e.code})`, 13);
    doc.font('Helvetica').fontSize(8.5).fillColor('#444444')
      .text(`${e.designation || '—'} · ${e.department || '—'} · ${e.location || '—'} · Tracking status now: ${STATUS_LABEL[e.status] ?? e.status}`, 32, doc.y, { width });
    doc.moveDown(0.5);
    heading('Daily summary', 10);
    table(
      ['Date', 'Login', 'Logout', 'Total', 'Active', 'Idle', 'Locked', 'Untracked', 'Complete', 'Sessions', 'Note'],
      [9, 11, 15, 8, 8, 8, 7, 8, 6, 6, 14],
      e.days.map(({ date, day }) => {
        const s = day?.summary;
        return [fmtDate(date), loginText(s, date), logoutText(s, date), s ? fmtDuration(s.totalSeconds) : '', s ? fmtDuration(s.activeSeconds) : '',
          s ? fmtDuration(s.idleSeconds) : '', s ? fmtDuration(s.lockedSeconds) : '', s ? fmtDuration(s.offlineSeconds) : '', s?.completenessPercent != null ? `${s.completenessPercent}%` : '',
          String(s?.sessionCount ?? 0), !day ? (e.status === 'not_installed' ? 'Agent not installed' : 'No data recorded') : ''];
      }),
    );
    const appTotals = new Map<string, { active: number; first: string; last: string }>();
    const siteTotals = new Map<string, { browser: string; domain: string; active: number; visits: number; first: string; last: string }>();
    const sessionRows: string[][] = [];
    const gapRows: string[][] = [];
    for (const { date, day } of e.days) {
      if (!day) continue;
      for (const a of day.applications) {
        const t = appTotals.get(a.app) ?? { active: 0, first: a.firstUsedAt, last: a.lastUsedAt };
        t.active += a.activeSeconds; if (a.firstUsedAt < t.first) t.first = a.firstUsedAt; if (a.lastUsedAt > t.last) t.last = a.lastUsedAt;
        appTotals.set(a.app, t);
      }
      for (const w of day.websites) {
        const key = `${w.browser}|${w.domain}`;
        const t = siteTotals.get(key) ?? { browser: w.browser, domain: w.domain, active: 0, visits: 0, first: w.firstVisitedAt, last: w.lastVisitedAt };
        t.active += w.activeSeconds; t.visits += w.visits; if (w.firstVisitedAt < t.first) t.first = w.firstVisitedAt; if (w.lastVisitedAt > t.last) t.last = w.lastVisitedAt;
        siteTotals.set(key, t);
      }
      for (const x of day.sessions) sessionRows.push([fmtDate(date), x.device, fmtTime(x.startedAt, date), sessionEndText(x, date), fmtDuration(x.seconds), (x.endReason ?? '').replace(/_/g, ' ')]);
      for (const g of day.gaps) gapRows.push([fmtDate(date), fmtTime(g.start), fmtTime(g.end), fmtDuration(g.seconds), g.reason]);
    }
    if (appTotals.size) {
      heading('Application usage (observed active time)', 10);
      table(['Application', 'First used', 'Last used', 'Active'], [40, 20, 20, 12],
        [...appTotals.entries()].sort((a, b) => b[1].active - a[1].active).slice(0, 40).map(([app, t]) => [app, fmtDateTime(t.first), fmtDateTime(t.last), fmtDuration(t.active)]));
    }
    if (siteTotals.size) {
      heading('Website usage (observed active time)', 10);
      table(['Browser', 'Domain', 'First visited', 'Last visited', 'Active', 'Visits'], [14, 34, 18, 18, 10, 6],
        [...siteTotals.values()].sort((a, b) => b.active - a.active).slice(0, 40).map((t) => [t.browser, t.domain, fmtDateTime(t.first), fmtDateTime(t.last), fmtDuration(t.active), String(t.visits)]));
    }
    if (sessionRows.length) { heading('Session history', 10); table(['Date', 'Device', 'Login', 'Logout', 'Duration', 'End reason'], [10, 20, 14, 18, 10, 16], sessionRows.slice(0, 200)); }
    if (e.syncFailures.length) {
      heading('Synchronisation failures', 10);
      table(['Received', 'Device', 'Batch', 'Events', 'Accepted', 'Duplicates', 'Rejected', 'Attempts'], [16, 18, 24, 7, 8, 9, 8, 8],
        e.syncFailures.slice(0, 100).map((f) => [fmtDateTime(f.receivedAt), f.device, f.batchId, String(f.events), String(f.accepted), String(f.duplicates), String(f.rejected), String(f.attempts)]));
    }
    if (gapRows.length) { heading('Missing data / offline periods', 10); table(['Date', 'From', 'To', 'Duration', 'Reason'], [12, 12, 12, 12, 40], gapRows.slice(0, 200)); }
    heading('Devices', 10);
    table(['Device', 'OS', 'Agent', 'Registration', 'Last heartbeat', 'Last sync', 'Pending', 'Failures', 'Sync problem'], [16, 14, 7, 9, 14, 14, 7, 7, 20],
      e.devices.length ? e.devices.map((d, i) => [d.deviceName, [d.osName, d.osVersion].filter(Boolean).join(' '), d.agentVersion ?? '', String(e.deviceRows[i]?.status ?? ''), fmtDateTime(d.lastHeartbeatAt), fmtDateTime(d.lastSyncAt), String(d.pendingEvents), String(d.connectionFailures), d.syncError ?? ''])
        : [['No tracking device registered', '', '', '', '', '', '', '', '']]);
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor('#888888').text(`BSC Textiles HRMS · Confidential · Page ${i + 1} of ${range.count}`, 32, doc.page.height - 24, { width, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}
