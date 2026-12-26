import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/index.js';
import { execute, query, queryOne } from '../src/db/index.js';
import { TicketService } from '../src/services/TicketService.js';
import { UserAccessService } from '../src/services/UserAccessService.js';
import { addEmployee, signIn, storeId, type Agent } from './helpers.js';

const app = createApp();
const ORIGIN = process.env.APP_ORIGIN || 'http://localhost:5173';
const run = Date.now().toString(36);
let admin: Agent;
let worker: Agent;
let workerId: number;
let itAdminId: number;

const report = (path: string, code = 'ER_BAD_FIELD_ERROR') =>
  worker.post('/api/activity/client-error').set('Origin', ORIGIN).send({ path, status: 500, module: 'user-access', code });
const incidentFor = (path: string) =>
  queryOne<{ id: number; ticket_id: number | null; status: string }>('SELECT id, ticket_id, status FROM error_incidents WHERE title LIKE ? ORDER BY id DESC', [`%${path}:%`]);
/** The same failure three times is what opens an automatic ticket. */
const openTicket = async (path: string) => {
  for (let i = 0; i < 3; i += 1) expect((await report(path)).status).toBe(200);
  const incident = await incidentFor(path);
  expect(incident?.ticket_id, 'three repeats open a ticket').toBeTruthy();
  return { incidentId: Number(incident!.id), ticketId: Number(incident!.ticket_id) };
};
const slaAlerts = (ticketId: number) =>
  query<{ employee_id: number; priority: string }>(
    `SELECT r.employee_id, n.priority FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id
     WHERE n.notif_type = 'ticket_sla' AND n.link = ?`, [`/tickets?ticket=${ticketId}`]);
const makeLate = (ticketId: number) => execute('UPDATE tickets SET sla_due_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR) WHERE id = ?', [ticketId]);

beforeAll(async () => {
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  const person = await addEmployee('employee', { location: await storeId('DAV') });
  workerId = person.id;
  worker = await signIn(app, person.email);
  itAdminId = (await addEmployee('it_admin')).id;
});
afterEach(() => vi.restoreAllMocks());

describe('database problems', () => {
  it.each(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS', 'ER_USER_LIMIT_REACHED'])('%s answers 503 and is logged', async (code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(UserAccessService, 'listEmployeesAccessSummary').mockRejectedValue(Object.assign(new Error('secret host 10.0.0.1'), { code }));
    const res = await admin.get('/api/user-access/employees');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'The service is busy. Please try again.', code: 'service_busy' });
    expect(log).toHaveBeenCalledWith('[api] unhandled error', expect.objectContaining({ code }));
  });

  it('a real error stays a 500 with its code and no SQL', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(UserAccessService, 'listEmployeesAccessSummary').mockRejectedValue(
      Object.assign(new Error("Unknown column 'e.x'"), { code: 'ER_BAD_FIELD_ERROR', sql: 'SELECT e.x FROM employees', sqlMessage: "Unknown column 'e.x'" }));
    const res = await admin.get('/api/user-access/employees');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('ER_BAD_FIELD_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/SELECT|e\.x/);
  });
});

describe('automatic error tickets', () => {
  it('store the error code, and refuse anything that is not a code', async () => {
    const path = `/code-${run}/a`;
    const { ticketId } = await openTicket(path);
    const ticket = await queryOne<{ description: string }>('SELECT description FROM tickets WHERE id = ?', [ticketId]);
    expect(ticket!.description).toContain('ER_BAD_FIELD_ERROR');
    expect(ticket!.description).not.toContain('Client error occurred');

    await report(`/code-${run}/b`, 'SELECT password FROM employees');
    const event = await queryOne<{ error_code: string; description: string; diagnostic: unknown }>('SELECT error_code, description, diagnostic FROM system_error_events ORDER BY id DESC LIMIT 1');
    expect(event!.error_code).toBe('HTTP_500');
    expect(JSON.stringify(event)).not.toContain('SELECT password');
  });

  it('send no SLA popup, while a ticket raised by a person still does', async () => {
    const { ticketId } = await openTicket(`/sla-${run}/a`);
    const raised = await worker.post('/api/tickets').set('Origin', ORIGIN).send({ subject: 'Printer is broken', description: 'The billing printer does not start.', category: 'Printer Issues', priority: 'medium' });
    expect(raised.status, JSON.stringify(raised.body)).toBeLessThan(300);
    const own = Number((await queryOne<{ id: number }>('SELECT MAX(id) AS id FROM tickets WHERE requester_id = ? AND subject = ?', [workerId, 'Printer is broken']))!.id);
    await makeLate(ticketId);
    await makeLate(own);
    await TicketService.escalateBreaches();
    expect(await slaAlerts(ticketId)).toHaveLength(0);
    expect(await slaAlerts(own)).toContainEqual({ employee_id: workerId, priority: 'critical' });
    // Still in the Tickets page.
    expect((await admin.get(`/api/tickets/${ticketId}`)).status).toBe(200);
  });

  it('close after 7 quiet days with a comment, summarise once a day for IT, and reopen as a new ticket', async () => {
    const quiet = await openTicket(`/quiet-${run}/a`);
    const recent = await openTicket(`/recent-${run}/a`);
    await execute('UPDATE error_incidents SET last_seen_at = DATE_SUB(NOW(3), INTERVAL 8 DAY) WHERE id = ?', [quiet.incidentId]);
    await execute('UPDATE error_incidents SET last_seen_at = DATE_SUB(NOW(3), INTERVAL 6 DAY) WHERE id = ?', [recent.incidentId]);

    expect((await TicketService.automaticErrorDaily()).resolved).toBeGreaterThanOrEqual(1);
    await TicketService.automaticErrorDaily();

    const status = async (id: number) => (await queryOne<{ status: string }>('SELECT status FROM tickets WHERE id = ?', [id]))!.status;
    expect(await status(quiet.ticketId)).toBe('resolved');
    expect(['new', 'assigned']).toContain(await status(recent.ticketId));
    const comments = await query<{ body: string }>("SELECT body FROM ticket_comments WHERE ticket_id = ? AND body LIKE '%7 days%'", [quiet.ticketId]);
    expect(comments).toHaveLength(1);

    const summaries = await query<{ employee_id: number; priority: string }>(
      "SELECT r.employee_id, n.priority FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE n.notif_type = 'ticket_auto_summary'");
    expect(summaries.filter((s) => s.employee_id === itAdminId)).toEqual([{ employee_id: itAdminId, priority: 'normal' }]);
    expect(summaries.some((s) => s.employee_id === workerId)).toBe(false);

    await report(`/quiet-${run}/a`);
    const again = await incidentFor(`/quiet-${run}/a`);
    expect(again!.status).toBe('ticket_created');
    expect(Number(again!.ticket_id)).toBeGreaterThan(quiet.ticketId);
    expect(await status(quiet.ticketId)).toBe('resolved');
  });
});
