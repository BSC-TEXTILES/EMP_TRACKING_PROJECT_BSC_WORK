import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { formatDateTime24 } from '../../lib/dates.js';

/**
 * Score rules shared by the checklist screen, the dashboard and every export, so
 * the numbers can never disagree:
 *   Scorable = Total − N/A,  Score = Compliant ÷ Scorable × 100 (2 decimals).
 * While a draft still has unanswered tasks they are left out of Scorable too, so
 * the figure is the score so far (a submitted audit has none, so the formula is exact).
 * A set with nothing scorable has no score (null → shown as "N/A", never 0%).
 */
export type AuditItemStatus = 'compliant' | 'need_action' | 'na' | 'unanswered';

export interface SectionSummary {
  department: string;
  totalTasks: number;
  compliant: number;
  needAction: number;
  na: number;
  unanswered: number;
  scorable: number;
  score: number | null;
  scoreLabel: string;
}

export interface AuditSummary {
  totalTasks: number;
  compliant: number;
  needAction: number;
  na: number;
  unanswered: number;
  answered: number;
  scorable: number;
  score: number | null;
  scoreLabel: string;
  completionPercent: number;
  sections: SectionSummary[];
}

export function computeScore(compliant: number, scorable: number): number | null {
  if (scorable <= 0) return null;
  return Math.round((compliant / scorable) * 10000) / 100;
}

/** One decimal at most, no trailing ".0": 100%, 87.5%, 66.7%. */
export function scoreLabel(score: number | null): string {
  if (score === null) return 'N/A';
  return `${Number(score.toFixed(1))}%`;
}

export function computeAuditSummary(items: { department: string; status: AuditItemStatus }[]): AuditSummary {
  const sectionMap = new Map<string, SectionSummary>();
  let compliant = 0;
  let needAction = 0;
  let na = 0;
  let unanswered = 0;
  for (const item of items) {
    let s = sectionMap.get(item.department);
    if (!s) {
      s = { department: item.department, totalTasks: 0, compliant: 0, needAction: 0, na: 0, unanswered: 0, scorable: 0, score: null, scoreLabel: 'N/A' };
      sectionMap.set(item.department, s);
    }
    s.totalTasks++;
    if (item.status === 'compliant') { s.compliant++; compliant++; }
    else if (item.status === 'need_action') { s.needAction++; needAction++; }
    else if (item.status === 'na') { s.na++; na++; }
    else { s.unanswered++; unanswered++; }
  }
  const sections = [...sectionMap.values()].map((s) => {
    const scorable = s.totalTasks - s.na - s.unanswered;
    const score = computeScore(s.compliant, scorable);
    return { ...s, scorable, score, scoreLabel: scoreLabel(score) };
  });
  const totalTasks = items.length;
  const scorable = totalTasks - na - unanswered;
  const score = computeScore(compliant, scorable);
  const answered = totalTasks - unanswered;
  return {
    totalTasks,
    compliant,
    needAction,
    na,
    unanswered,
    answered,
    scorable,
    score,
    scoreLabel: scoreLabel(score),
    completionPercent: totalTasks > 0 ? Math.round((answered / totalTasks) * 1000) / 10 : 0,
    sections,
  };
}

// ---------------------------------------------------------------- Report data

export interface AuditReportItem {
  sl: number;
  department: string;
  tag: string | null;
  title: string;
  description: string;
  status: AuditItemStatus;
  notes: string;
  naReason: string;
  priority: string | null;
  responsibleName: string | null;
  assignedDepartment: string | null;
  correctiveAction: string;
  dueDate: string | null;
  actionStatus: string;
  resolutionNotes: string;
  verifiedByName: string | null;
  evidenceCount: number;
}

export interface AuditReportData {
  id: number;
  status: 'draft' | 'submitted';
  auditDate: string;
  shift: 'morning' | 'night';
  locationName: string;
  floorName: string;
  conductedByName: string;
  inChargeName: string | null;
  submittedAt: string | null;
  declaredAt: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  items: AuditReportItem[];
  summary: AuditSummary;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-12-17 → "Dec 17, 2026" (the reference report's style). */
export function formatAuditDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function shiftLabel(shift: string): { short: string; title: string } {
  return shift === 'night'
    ? { short: 'CLOSING', title: 'Night Closing SOP Checklist' }
    : { short: 'OPENING', title: 'Morning Opening SOP Checklist' };
}

export function statusLabel(status: string): string {
  if (status === 'compliant') return 'COMPLIANT';
  if (status === 'need_action') return 'NEED ACTION';
  if (status === 'na') return 'N/A';
  return 'NOT ANSWERED';
}

const ACTION_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  pending_verification: 'Pending Verification',
  resolved: 'Resolved',
  reopened: 'Reopened',
};
export function actionStatusLabel(status: string): string {
  return ACTION_LABELS[status] ?? status;
}

function showroomName(locationName: string): string {
  const upper = locationName.toUpperCase();
  return /SHOWROOM|STORE|MALL/.test(upper) ? upper : `${upper} SHOWROOM`;
}

export function reportFileBase(data: AuditReportData): string {
  const safe = (v: string) => v.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `BSC_Store_SOP_Report_${shiftLabel(data.shift).short}_${safe(data.floorName)}_${safe(data.locationName)}_${data.auditDate}`;
}

// ------------------------------------------------------------------------ PDF

const C = {
  blue: '#0284C7',
  blueDark: '#0369A1',
  navy: '#0F172A',
  ink: '#1E293B',
  muted: '#475569',
  faint: '#94A3B8',
  border: '#CBD5E1',
  zebra: '#F8FAFC',
  green: '#16A34A',
  orange: '#EA580C',
  red: '#DC2626',
  panel: '#F0F9FF',
  panelBorder: '#38BDF8',
};

function statusColor(status: string): string {
  if (status === 'compliant') return C.green;
  if (status === 'need_action') return C.orange;
  if (status === 'na') return C.muted;
  return C.red;
}

/**
 * Renders the audit in the layout of the BSC reference report: header with logo
 * block, five summary metrics, section summary table, 4-column task table with a
 * repeated header on every page and rows that never split, then the verification
 * record. No watermark is drawn, so nothing can cover the checklist text.
 */
export function renderAuditPdf(data: AuditReportData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `BSC Store Operations Audit ${data.auditDate}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = 40;
  const width = doc.page.width - 80;
  const bottomLimit = doc.page.height - 60; // keep clear of the footer band
  const shift = shiftLabel(data.shift);
  const sm = data.summary;

  // ---- Header
  let y = 40;
  doc.font('Helvetica-Bold').fontSize(17).fillColor(C.blue).text('BSC TEXTILE MALL - STORE OPERATIONS AUDIT', left, y, { width: width - 70 });
  y = doc.y + 2;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(C.navy).text(`${showroomName(data.locationName)} • ${data.floorName} Overall Audit`, left, y, { width: width - 70 });
  y = doc.y + 3;
  doc.font('Helvetica').fontSize(10).fillColor(C.muted).text(shift.title, left, y);
  y = doc.y + 3;
  const metaParts = [`Shift: ${shift.short}`, `Date: ${formatAuditDate(data.auditDate)}`, `Conducted By: ${data.conductedByName}`];
  if (data.inChargeName && data.inChargeName !== data.conductedByName) metaParts.push(`Floor In-Charge: ${data.inChargeName}`);
  doc.fontSize(9).fillColor(C.ink).text(metaParts.join('  |  '), left, y, { width });
  y = doc.y + 6;

  // Logo block (top right)
  doc.roundedRect(left + width - 56, 36, 56, 56, 8).fill(C.blue);
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#FFFFFF').text('BSC', left + width - 56, 56, { width: 56, align: 'center' });

  if (data.status === 'draft') {
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.red)
      .text('DRAFT — NOT SUBMITTED. Figures reflect answers saved so far.', left, y, { width });
    y = doc.y + 4;
  }

  // Summary metrics row
  const metrics: [string, string][] = [
    [`Total Tasks: ${sm.totalTasks}`, C.ink],
    [`Compliant: ${sm.compliant}`, C.green],
    [`Need Action: ${sm.needAction}`, C.orange],
    [`N/A: ${sm.na}`, C.muted],
    [`Overall Score: ${sm.scoreLabel}`, C.blue],
  ];
  const mw = width / metrics.length;
  metrics.forEach(([label, color], i) => {
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(color).text(label, left + i * mw, y, { width: mw, lineBreak: false });
  });
  y += 16;
  doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1.5).strokeColor(C.blue).stroke();
  y += 12;

  // ---- Section summary table
  const sCols = [width * 0.46, width * 0.2, width * 0.17, width * 0.17];
  const sHead = ['Section / Department', 'Compliant / Scorable', 'Issues Flagged', 'Section Score'];
  const drawSectionHeader = () => {
    doc.rect(left, y, width, 20).fill(C.navy);
    let x = left;
    sHead.forEach((h, i) => {
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF')
        .text(h, x + 6, y + 6, { width: sCols[i] - 12, align: i === 0 ? 'left' : 'center', lineBreak: false });
      x += sCols[i];
    });
    y += 20;
  };
  drawSectionHeader();
  sm.sections.forEach((s, idx) => {
    if (y + 19 > bottomLimit) { doc.addPage(); y = 40; drawSectionHeader(); }
    if (idx % 2 === 0) doc.rect(left, y, width, 19).fill(C.zebra);
    doc.rect(left, y, width, 19).lineWidth(0.5).strokeColor(C.border).stroke();
    const cells = [s.department, `${s.compliant} / ${s.scorable}`, String(s.needAction), s.scoreLabel];
    let x = left;
    cells.forEach((c, i) => {
      doc.font(i === 0 || i === 3 ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5)
        .fillColor(i === 2 && s.needAction > 0 ? C.orange : C.ink)
        .text(c, x + 6, y + 5.5, { width: sCols[i] - 12, align: i === 0 ? 'left' : 'center', lineBreak: false, ellipsis: true });
      x += sCols[i];
    });
    y += 19;
  });
  y += 16;

  // ---- Task table
  const tCols = [26, 98, width - 26 - 98 - 88, 88];
  const tHead = ['#', 'Category', 'Checklist Task & Standard Operating Procedure', 'Status'];
  const drawTaskHeader = () => {
    doc.rect(left, y, width, 22).fill(C.blue);
    let x = left;
    tHead.forEach((h, i) => {
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF')
        .text(h, x + 6, y + 7, { width: tCols[i] - 12, align: i === 0 ? 'center' : 'left', lineBreak: false });
      x += tCols[i];
    });
    y += 22;
  };
  const pad = 6;
  const detailLines = (it: AuditReportItem): string[] => {
    const lines: string[] = [];
    if (it.status === 'need_action') {
      if (it.notes) lines.push(`Issue: ${it.notes}`);
      const meta = [
        it.priority ? `Priority: ${it.priority.toUpperCase()}` : '',
        it.responsibleName ? `Responsible: ${it.responsibleName}` : '',
        it.assignedDepartment ? `Team: ${it.assignedDepartment}` : '',
        it.dueDate ? `Due: ${formatAuditDate(it.dueDate)}` : '',
        `Action: ${actionStatusLabel(it.actionStatus)}`,
      ].filter(Boolean);
      lines.push(meta.join('  •  '));
      if (it.correctiveAction) lines.push(`Corrective action: ${it.correctiveAction}`);
      if (it.resolutionNotes) lines.push(`Resolution: ${it.resolutionNotes}`);
      if (it.evidenceCount > 0) lines.push(`Evidence attached: ${it.evidenceCount} file(s)`);
    } else if (it.status === 'na') {
      if (it.naReason) lines.push(`N/A reason: ${it.naReason}`);
    } else if (it.notes) {
      lines.push(`Remarks: ${it.notes}`);
    }
    return lines;
  };

  const measureRow = (it: AuditReportItem) => {
    const w = tCols[2] - pad * 2;
    doc.font('Helvetica').fontSize(8.5);
    const head = `${it.tag ? `[${it.tag}] ` : ''}${it.title}`;
    let h = doc.heightOfString(head, { width: w }) + doc.heightOfString(it.description || ' ', { width: w });
    doc.fontSize(7.8);
    for (const line of detailLines(it)) h += doc.heightOfString(line, { width: w }) + 1;
    doc.font('Helvetica-Bold').fontSize(8.5);
    const catH = doc.heightOfString(it.department, { width: tCols[1] - pad * 2 });
    return Math.max(h, catH) + pad * 2 + 2;
  };

  if (y + 60 > bottomLimit) { doc.addPage(); y = 40; }
  drawTaskHeader();
  data.items.forEach((it, idx) => {
    const rowH = measureRow(it);
    if (y + rowH > bottomLimit) { doc.addPage(); y = 40; drawTaskHeader(); }
    if (idx % 2 === 1) doc.rect(left, y, width, rowH).fill(C.zebra);
    // cell borders
    let x = left;
    for (const cw of tCols) {
      doc.rect(x, y, cw, rowH).lineWidth(0.5).strokeColor(C.border).stroke();
      x += cw;
    }
    x = left;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink).text(String(it.sl), x, y + pad, { width: tCols[0], align: 'center' });
    x += tCols[0];
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.navy).text(it.department, x + pad, y + pad, { width: tCols[1] - pad * 2 });
    x += tCols[1];
    const tw = tCols[2] - pad * 2;
    doc.font('Helvetica').fontSize(8.5).fillColor(C.ink)
      .text(`${it.tag ? `[${it.tag}] ` : ''}${it.title}`, x + pad, y + pad, { width: tw });
    doc.fillColor(C.ink).text(it.description || '', x + pad, doc.y, { width: tw });
    const lines = detailLines(it);
    if (lines.length) {
      doc.fontSize(7.8).fillColor(it.status === 'need_action' ? C.orange : C.muted);
      for (const line of lines) doc.text(line, x + pad, doc.y + 1, { width: tw });
    }
    x += tCols[2];
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(statusColor(it.status))
      .text(statusLabel(it.status), x + pad, y + pad, { width: tCols[3] - pad * 2, align: 'center' });
    y += rowH;
  });
  y += 18;

  // ---- Verification record
  const boxH = 104;
  if (y + boxH > bottomLimit) { doc.addPage(); y = 40; }
  doc.roundedRect(left, y, width, boxH, 6).lineWidth(1).fillAndStroke(C.panel, C.panelBorder);
  const half = width / 2;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(C.blueDark).text('AUDIT VERIFICATION RECORD', left + 16, y + 14, { width: half - 20 });
  doc.font('Helvetica').fontSize(8.5).fillColor(C.muted)
    .text(`BSC Textile Mall Store Operations Department • ${data.floorName}`, left + 16, doc.y + 4, { width: half - 20 })
    .text(`Audit date: ${formatAuditDate(data.auditDate)}  •  ${shift.title}`, left + 16, doc.y + 2, { width: half - 20 })
    .text(data.submittedAt ? `Submitted: ${formatDateTime24(data.submittedAt)}` : 'Status: Draft (not submitted)', left + 16, doc.y + 2, { width: half - 20 })
    .text(data.verifiedAt ? `Verified: ${data.verifiedByName ?? '—'} at ${formatDateTime24(data.verifiedAt)}` : 'Verification: Pending', left + 16, doc.y + 2, { width: half - 20 });
  const rx = left + half + 10;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text('Conducted & Authorized By', rx, y + 14, { width: half - 26 });
  doc.font('Helvetica-Bold').fontSize(11.5).fillColor(C.navy).text(data.inChargeName ?? data.conductedByName, rx, doc.y + 3, { width: half - 26 });
  doc.font('Helvetica').fontSize(8.5).fillColor(C.blueDark).text(`BSC Textile Mall ${data.locationName}${/showroom/i.test(data.locationName) ? '' : ' Showroom'}`, rx, doc.y + 2, { width: half - 26 });
  const sigY = y + boxH - 22;
  doc.moveTo(rx, sigY).lineTo(rx + 150, sigY).lineWidth(0.6).strokeColor(C.faint).stroke();
  doc.font('Helvetica').fontSize(7.5).fillColor(C.faint).text('Authorized Signature', rx, sigY + 3, { width: 150 });

  // ---- Footer on every page
  const range = doc.bufferedPageRange();
  const footer = `BSC Textile Mall - ${data.locationName}${/showroom/i.test(data.locationName) ? '' : ' Showroom'} Official ${data.floorName} Audit Report`;
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const fy = doc.page.height - 36;
    const prevBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing below the margin must not create a new page
    doc.font('Helvetica').fontSize(7.5).fillColor(C.faint)
      .text(footer, left, fy, { width: width - 80, lineBreak: false })
      .text(`Page ${i + 1} of ${range.count}`, left + width - 80, fy, { width: 80, align: 'right', lineBreak: false });
    doc.page.margins.bottom = prevBottom;
  }
  doc.end();
  return done;
}

// ---------------------------------------------------------------- Excel / CSV

const TASK_COLUMNS = [
  'Task #', 'Department', 'Tag', 'Task', 'SOP Description', 'Status', 'Remarks / Issue', 'N/A Reason',
  'Priority', 'Responsible Employee', 'Assigned Team', 'Corrective Action', 'Due Date', 'Resolution Status',
  'Resolution Notes', 'Verified By', 'Evidence Files',
];

function taskRow(it: AuditReportItem): (string | number)[] {
  return [
    it.sl,
    it.department,
    it.tag ?? '',
    it.title,
    it.description,
    statusLabel(it.status),
    it.notes,
    it.naReason,
    it.priority ? it.priority.toUpperCase() : '',
    it.responsibleName ?? '',
    it.assignedDepartment ?? '',
    it.correctiveAction,
    it.dueDate ? formatAuditDate(it.dueDate) : '',
    it.status === 'need_action' ? actionStatusLabel(it.actionStatus) : '',
    it.resolutionNotes,
    it.verifiedByName ?? '',
    it.evidenceCount,
  ];
}

export async function renderAuditExcel(data: AuditReportData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BSC Textile Mall';
  const ws = wb.addWorksheet('Audit Report', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const shift = shiftLabel(data.shift);
  const sm = data.summary;
  ws.addRow(['BSC TEXTILE MALL - STORE OPERATIONS AUDIT']).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
  ws.addRow([`${showroomName(data.locationName)} • ${data.floorName} Overall Audit`]).font = { bold: true };
  ws.addRow([shift.title]);
  ws.addRow([`Shift: ${shift.short}`, `Date: ${formatAuditDate(data.auditDate)}`, `Conducted By: ${data.conductedByName}`, `Floor In-Charge: ${data.inChargeName ?? '—'}`, `Status: ${data.status === 'submitted' ? 'Submitted' : 'Draft'}`]);
  ws.addRow([`Total Tasks: ${sm.totalTasks}`, `Compliant: ${sm.compliant}`, `Need Action: ${sm.needAction}`, `N/A: ${sm.na}`, `Overall Score: ${sm.scoreLabel}`]).font = { bold: true };
  ws.addRow([]);
  const sh = ws.addRow(['Section / Department', 'Compliant / Scorable', 'Issues Flagged', 'Section Score']);
  sh.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } }; });
  for (const s of sm.sections) ws.addRow([s.department, `${s.compliant} / ${s.scorable}`, s.needAction, s.scoreLabel]);
  ws.addRow([]);
  const th = ws.addRow(TASK_COLUMNS);
  th.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0284C7' } };
    c.alignment = { vertical: 'middle', wrapText: true };
  });
  for (const it of data.items) {
    const r = ws.addRow(taskRow(it));
    r.alignment = { vertical: 'top', wrapText: true };
    const statusCell = r.getCell(6);
    statusCell.font = { bold: true, color: { argb: it.status === 'compliant' ? 'FF16A34A' : it.status === 'need_action' ? 'FFEA580C' : 'FF475569' } };
  }
  const widths = [7, 26, 24, 42, 70, 14, 34, 26, 10, 22, 20, 34, 13, 18, 30, 18, 9];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.addRow([]);
  ws.addRow(['AUDIT VERIFICATION RECORD']).font = { bold: true, color: { argb: 'FF0369A1' } };
  ws.addRow(['Conducted & Authorized By', data.inChargeName ?? data.conductedByName]);
  ws.addRow(['Submitted', data.submittedAt ? formatDateTime24(data.submittedAt) : 'Draft (not submitted)']);
  ws.addRow(['Verified', data.verifiedAt ? `${data.verifiedByName ?? '—'} at ${formatDateTime24(data.verifiedAt)}` : 'Pending']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function csvCell(value: unknown): string {
  const str = String(value ?? '');
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function renderAuditCsv(data: AuditReportData): Buffer {
  const shift = shiftLabel(data.shift);
  const lines = [
    ['BSC TEXTILE MALL - STORE OPERATIONS AUDIT'],
    ['Store', data.locationName, 'Floor', data.floorName, 'Shift', shift.short, 'Date', formatAuditDate(data.auditDate)],
    ['Conducted By', data.conductedByName, 'Floor In-Charge', data.inChargeName ?? '', 'Status', data.status],
    ['Total Tasks', data.summary.totalTasks, 'Compliant', data.summary.compliant, 'Need Action', data.summary.needAction, 'N/A', data.summary.na, 'Overall Score', data.summary.scoreLabel],
    [],
    TASK_COLUMNS,
    ...data.items.map(taskRow),
  ];
  // BOM so Excel opens UTF-8 (°C, –, •) correctly.
  return Buffer.from('﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n'), 'utf8');
}
