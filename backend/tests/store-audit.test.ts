import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, query, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { addEmployee, signIn } from './helpers.js';

const app = createApp();
afterAll(async () => {
  await closePool();
});

const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';

async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

interface AuditTask {
  sopTaskId: number;
  department: string;
  tag: string | null;
  title: string;
  status: string;
  itemId: number | null;
}

describe('Store Operations Audit — 44-task SOP, autosave, submit, scoring, issues, reports', () => {
  it('runs the full audit workflow end to end', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const auditDate = addDays(today(), -1);

    // The migration seeds exactly 44 BSC opening tasks across 12 sections.
    const seeded = await query<{ department: string }>("SELECT department FROM sop_tasks WHERE seed_key LIKE 'bsc-open-%'");
    expect(seeded.length).toBe(44);
    expect(new Set(seeded.map((s) => s.department)).size).toBe(12);

    const setup = await admin.get('/api/mall/audit/setup');
    expect(setup.status, JSON.stringify(setup.body)).toBe(200);
    expect(setup.body.locations.length).toBeGreaterThan(0);
    expect(setup.body.floors.length).toBeGreaterThan(0);
    const locationId: number = setup.body.locations[0].id;
    const floorId: number = setup.body.floors[0].id;
    const ctx = `date=${auditDate}&floorId=${floorId}&shift=morning&locationId=${locationId}`;

    // 1. Load the checklist: all 44 seeded tasks are present, nothing answered yet.
    const first = await admin.get(`/api/mall/checklist?${ctx}`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.status).toBe('none');
    const tasks: AuditTask[] = first.body.tasks;
    const seededTitles = new Set((await query<{ title: string }>("SELECT title FROM sop_tasks WHERE seed_key LIKE 'bsc-open-%'")).map((r) => r.title));
    expect(tasks.filter((t) => seededTitles.has(t.title)).length).toBe(44);
    expect(tasks.every((t) => t.status === 'unanswered')).toBe(true);
    expect(first.body.summary.scoreLabel).toBe('N/A');

    const body = (items: unknown[], extra: Record<string, unknown> = {}) => ({
      auditDate, floorId, shift: 'morning', locationId, items, ...extra,
    });

    // 2. Autosave a partial draft; it survives a reload.
    const draft = await admin.put('/api/mall/checklist/draft').send(body([
      { sopTaskId: tasks[0].sopTaskId, status: 'compliant' },
      { sopTaskId: tasks[1].sopTaskId, status: 'na', naReason: 'Zone closed for renovation' },
    ]));
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.status).toBe('draft');
    const reloaded = await admin.get(`/api/mall/checklist?${ctx}`);
    expect(reloaded.body.status).toBe('draft');
    expect(reloaded.body.tasks[0].status).toBe('compliant');
    expect(reloaded.body.tasks[1].status).toBe('na');
    expect(reloaded.body.tasks[1].naReason).toBe('Zone closed for renovation');
    expect(reloaded.body.tasks[2].status).toBe('unanswered');

    // 3. Submission is refused while tasks are unanswered or details are missing.
    const incomplete = await admin.post('/api/mall/checklist').send(body([{ sopTaskId: tasks[0].sopTaskId, status: 'compliant' }], { declaration: true }));
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error?.message ?? JSON.stringify(incomplete.body)).toContain('not answered');

    const responsible = await queryOne<{ id: number; email: string }>(
      `SELECT e.id, e.email FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    expect(responsible).toBeDefined();

    // Answers: task 0 Need Action, every task of one whole section N/A, everything else Compliant.
    const naSection = tasks.find((t) => t.tag && t.department === 'Floor Maintenance & Facility')!.department;
    const answer = (t: AuditTask, idx: number) => {
      if (idx === 0) {
        return {
          sopTaskId: t.sopTaskId, status: 'need_action', notes: 'Two cove lights fused near suit racks',
          priority: 'high', correctiveAction: 'Replace fused cove lights', dueDate: auditDate, responsibleEmployeeId: responsible!.id,
        };
      }
      if (t.department === naSection) return { sopTaskId: t.sopTaskId, status: 'na', naReason: 'Facility team audit this week' };
      return { sopTaskId: t.sopTaskId, status: 'compliant' };
    };
    const missingDetails = tasks.map((t, i) => (i === 0 ? { sopTaskId: t.sopTaskId, status: 'need_action', notes: 'x' } : answer(t, i)));
    const noDetails = await admin.post('/api/mall/checklist').send(body(missingDetails, { declaration: true }));
    expect(noDetails.status).toBe(422);
    expect(JSON.stringify(noDetails.body)).toContain('corrective action is required');

    const noDeclaration = await admin.post('/api/mall/checklist').send(body(tasks.map(answer)));
    expect(noDeclaration.status).toBe(400);

    // 4. Valid submission; scores are computed on the server from stored answers.
    const submitted = await admin.post('/api/mall/checklist').send(body(tasks.map(answer), { declaration: true }));
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect(submitted.body.status).toBe('submitted');
    const sm = submitted.body.summary;
    const naCount = tasks.filter((t, i) => i !== 0 && t.department === naSection).length;
    expect(sm.totalTasks).toBe(tasks.length);
    expect(sm.na).toBe(naCount);
    expect(sm.needAction).toBe(1);
    expect(sm.compliant).toBe(tasks.length - naCount - 1);
    expect(sm.scorable).toBe(tasks.length - naCount);
    expect(sm.score).toBe(Math.round(((tasks.length - naCount - 1) / (tasks.length - naCount)) * 10000) / 100);
    const naSectionSummary = sm.sections.find((s: { department: string }) => s.department === naSection);
    expect(naSectionSummary.scoreLabel).toBe('N/A'); // a section with nothing scorable is N/A, never 0%
    const reportId: number = submitted.body.reportId;

    // 5. A submitted audit is locked against duplicate submission and silent edits.
    expect((await admin.post('/api/mall/checklist').send(body(tasks.map(answer), { declaration: true }))).status).toBe(409);
    expect((await admin.put('/api/mall/checklist/draft').send(body([{ sopTaskId: tasks[2].sopTaskId, status: 'compliant' }]))).status).toBe(409);

    // 6. Editing the SOP master never changes the submitted report (snapshot).
    const originalTitle = tasks[0].title;
    const edit = await admin.patch(`/api/mall/sop-tasks/${tasks[0].sopTaskId}`).send({ title: `${originalTitle} (revised)` });
    expect(edit.status).toBe(200);
    expect(edit.body.versionBumped).toBe(true);
    const frozen = await admin.get(`/api/mall/checklist/reports/${reportId}`);
    expect(frozen.status).toBe(200);
    expect(frozen.body.items[0].title).toBe(originalTitle);
    await admin.patch(`/api/mall/sop-tasks/${tasks[0].sopTaskId}`).send({ title: originalTitle });

    // 7. Need Action became a tracked issue; the responsible employee works it, a manager verifies.
    const issues = await admin.get(`/api/mall/audit-issues?fromDate=${auditDate}&toDate=${auditDate}&locationId=${locationId}`);
    expect(issues.status).toBe(200);
    const issue = issues.body.issues.find((i: { reportId: number }) => i.reportId === reportId);
    expect(issue).toBeDefined();
    expect(issue.actionStatus).toBe('open');
    expect(issue.priority).toBe('high');
    expect(issue.responsibleEmployeeId).toBe(responsible!.id);

    const worker = await loginAs(responsible!.email);
    const mine = await worker.get('/api/mall/audit-issues');
    expect(mine.status).toBe(200);
    expect(mine.body.issues.some((i: { id: number }) => i.id === issue.id)).toBe(true);
    // The assignee cannot open the full audit of a floor they are not assigned to.
    expect((await worker.get(`/api/mall/checklist/reports/${reportId}`)).status).toBe(403);
    // ...and cannot verify their own fix.
    expect((await worker.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'start' })).status).toBe(200);
    expect((await worker.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'submit_for_verification' })).status).toBe(400);
    expect((await worker.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'submit_for_verification', resolutionNotes: 'Replaced both lights' })).status).toBe(200);
    expect((await worker.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'verify' })).status).toBe(403);
    const verified = await admin.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'verify' });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body.actionStatus).toBe('resolved');
    const hist = await admin.get(`/api/mall/audit-issues/${issue.id}`);
    expect(hist.body.history.map((h: { action: string }) => h.action)).toEqual(
      expect.arrayContaining(['issue_created', 'start', 'submit_for_verification', 'verify']),
    );

    // 8. Reports: PDF, Excel and CSV are generated from the saved audit.
    const pdf = await admin
      .get(`/api/mall/checklist/reports/${reportId}/export?format=pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    const xlsx = await admin.get(`/api/mall/checklist/reports/${reportId}/export?format=excel`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    const csv = await admin.get(`/api/mall/checklist/reports/${reportId}/export?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(originalTitle);
    expect(csv.text).toContain('NEED ACTION');

    // 9. Verification and reopen are manager actions and keep the audit trail.
    // The person who submitted the audit can never verify it, whatever their role.
    expect((await admin.post(`/api/mall/checklist/reports/${reportId}/verify`)).status).toBe(403);
    const second = await signIn(app, (await addEmployee('general_manager')).email);
    expect((await second.post(`/api/mall/checklist/reports/${reportId}/verify`)).status).toBe(200);
    expect((await second.post(`/api/mall/checklist/reports/${reportId}/verify`)).status).toBe(409);
    expect((await worker.post(`/api/mall/checklist/reports/${reportId}/reopen`).send({ reason: 'Recount needed' })).status).toBe(403);
    expect((await admin.post(`/api/mall/checklist/reports/${reportId}/reopen`).send({ reason: 'Recount needed' })).status).toBe(200);
    const reopened = await admin.get(`/api/mall/checklist?${ctx}`);
    expect(reopened.body.status).toBe('draft');
    expect(reopened.body.tasks[0].status).toBe('need_action');

    // 10. History lists the audit; the dashboard reflects it.
    const history = await admin.get(`/api/mall/checklist/reports?fromDate=${auditDate}&toDate=${auditDate}`);
    expect(history.status).toBe(200);
    expect(history.body.reports.some((r: { id: number }) => r.id === reportId)).toBe(true);
    const dash = await admin.get(`/api/mall/audit/dashboard?date=${auditDate}&locationId=${locationId}`);
    expect(dash.status, JSON.stringify(dash.body)).toBe(200);
    expect(dash.body.coverage.length).toBeGreaterThan(0);
  });
});
