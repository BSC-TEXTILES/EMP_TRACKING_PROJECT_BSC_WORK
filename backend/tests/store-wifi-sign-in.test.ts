import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// The limits a live server has; the other tests run with a wider one.
const { TRIES, ADDRESS } = vi.hoisted(() => {
  process.env.LOGIN_RATE_LIMIT_MAX = '20';
  process.env.LOGIN_FAILURES_PER_ADDRESS = '60';
  return { TRIES: 20, ADDRESS: 60 };
});
import { closePool, execute } from '../src/db/index.js';
import { createApp } from '../src/index.js';
import { resetRateLimits } from '../src/middleware/security.js';
import { addEmployee, PASSWORD, storeId } from './helpers.js';

const app = createApp();
const people: { id: number; email: string }[] = [];
const signIn = (identifier: string, password = PASSWORD) =>
  request(app).post('/api/auth/login').set('Origin', process.env.APP_ORIGIN || 'http://localhost:5173').send({ identifier, password });

beforeAll(async () => {
  const location = await storeId('DAV');
  for (let i = 0; i < 25; i += 1) people.push(await addEmployee('employee', { location }));
});
const forget = async () => { resetRateLimits(); await execute('UPDATE login_history SET created_at = DATE_SUB(created_at, INTERVAL 1 HOUR) WHERE success = 0'); };
beforeEach(forget);
afterAll(async () => {
  await forget();
  await execute(`UPDATE employees SET status = 'inactive' WHERE id IN (${people.map((p) => p.id).join(',')})`);
  await closePool();
});

describe('signing in from one store network', () => {
  it('more people than the limit of one account can sign in', async () => {
    expect(people.length).toBeGreaterThan(TRIES);
    for (const p of people) { const r = await signIn(p.email); expect(r.status, JSON.stringify(r.body)).toBe(200); }
  }, 60_000);

  it('one account cannot be tried without end, whatever the spelling; others still get in', async () => {
    let last = 0;
    for (let i = 0; i <= TRIES; i += 1) last = (await signIn(i % 2 ? 'nobody@workforce.test' : ' NOBODY@workforce.test', 'wrong')).status;
    expect(last).toBe(429);
    expect((await signIn(people[0].email)).status).toBe(200);
  }, 60_000);

  it('trying many accounts from one address is stopped', async () => {
    let refused = 0;
    for (let i = 0; i < ADDRESS + 3; i += 1) if ((await signIn(`guess-${i}@workforce.test`, 'wrong')).status === 429) refused += 1;
    expect(refused).toBe(3);
  }, 60_000);
});
