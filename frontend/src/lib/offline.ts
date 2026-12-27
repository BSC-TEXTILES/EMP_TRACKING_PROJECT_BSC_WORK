import { ApiError } from './apiError';

/**
 * Attendance and grooming without internet.
 *
 * - The last answer of the few pages a head needs is kept on the phone and shown when the
 *   server cannot be reached.
 * - Marks made meanwhile are kept in order and sent when the connection is back. They belong to
 *   the person who made them and are never sent under another sign-in.
 * - What the server refuses is shown to the person; it never disappears silently.
 */

type Json = Record<string, unknown>;
export interface Waiting { id: string; userId: number; method: 'POST' | 'PUT'; path: string; body: Json; at: number }
export interface Refused { id: string; userId: number; what: string; reason: string }
export interface OfflineState { shownFrom: number | null; waiting: number; refused: Refused[] }

const CACHE = 'wfm_offline_get:';
const QUEUE = 'wfm_offline_marks_v1';
const REFUSED = 'wfm_offline_refused_v1';
const CHANGED = 'offline:changed';
export const SENT = 'offline:sent';
const DAY = 24 * 3_600_000;
/** Pages of one day are of no use the day after; who I am and which team is mine stay longer. */
const KEEP: [RegExp, number][] = [
  [/^\/auth\/me$/, 7 * DAY], [/^\/store-org\/my-section$/, 7 * DAY], [/^\/employees\/allowed-locations$/, 7 * DAY], [/^\/mall\/structure$/, 7 * DAY],
  [/^\/department-attendance\/register\?/, DAY], [/^\/mall\/grooming\?(?!.*search=)/, DAY], [/^\/store-tasks\/my-day$/, DAY],
  [/^\/role-sop\/dashboard\?/, DAY], [/^\/department-stock\/(daily|transfers)\?/, DAY],
];
const MARKS = new Set(['/department-attendance/mark', '/mall/grooming/item', '/mall/grooming/check-many']);

let shownFrom: number | null = null;
let snapshot: OfflineState | null = null;

function read<T>(key: string, empty: T): T {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : empty; } catch { return empty; }
}
/** False when the phone has no room: the caller must then say "not saved". */
function write(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function changed() { snapshot = null; window.dispatchEvent(new Event(CHANGED)); }
function me(): number { return read<{ data?: { user?: { id?: number } } }>(`${CACHE}/auth/me`, {}).data?.user?.id ?? 0; }
const queue = () => read<Waiting[]>(QUEUE, []);
const mine = () => { const id = me(); return id ? queue().filter((w) => w.userId === id) : []; };

export function offlineState(): OfflineState {
  const id = me();
  return (snapshot ??= { shownFrom, waiting: mine().length, refused: read<Refused[]>(REFUSED, []).filter((r) => r.userId === id) });
}
export function watchOffline(listener: () => void): () => void {
  const other = (e: StorageEvent) => { if (e.key === QUEUE || e.key === REFUSED) { snapshot = null; listener(); } };
  window.addEventListener(CHANGED, listener);
  window.addEventListener('storage', other);
  return () => { window.removeEventListener(CHANGED, listener); window.removeEventListener('storage', other); };
}
export function seenRefused(): void {
  const id = me();
  write(REFUSED, read<Refused[]>(REFUSED, []).filter((r) => r.userId !== id));
  changed();
}

// ------------------------------------------------------------------ reading

const keepFor = (path: string) => KEEP.find(([p]) => p.test(path))?.[1] ?? 0;
export const unreachable = (error: unknown) => error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout' || [502, 503, 504].includes(error.status) && error.code === 'service_unavailable');

export function keepAnswer(path: string, data: unknown): void {
  if (!keepFor(path)) return;
  if (!write(CACHE + path, { at: Date.now(), data })) {
    // No room: old days go first, then try once more.
    dropAnswers((_, at) => Date.now() - at > DAY / 2);
    write(CACHE + path, { at: Date.now(), data });
  }
  // Who is signed in decides whose waiting marks are shown.
  if (shownFrom !== null || path === '/auth/me') { shownFrom = null; changed(); }
}
export function keptAnswer(path: string): { at: number; data: unknown } | null {
  const max = keepFor(path);
  const kept = max ? read<{ at: number; data: unknown } | null>(CACHE + path, null) : null;
  return kept && Date.now() - kept.at < max ? kept : null;
}
export function showKept(kept: { at: number; data: unknown }): void {
  if (shownFrom === null || kept.at < shownFrom) { shownFrom = kept.at; changed(); }
}
function dropAnswers(which: (path: string, at: number) => boolean): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(CACHE)) continue;
      const path = key.slice(CACHE.length);
      if (which(path, read<{ at?: number }>(key, {}).at ?? 0)) localStorage.removeItem(key);
    }
  } catch { /* storage unavailable */ }
}
/** After signing out nobody finds the names of the team on this phone. Unsent marks stay for their owner. */
export function forgetAnswers(): void { dropAnswers(() => true); shownFrom = null; changed(); }

/** The page shows the marks that still wait on this phone, also right after the connection returns. */
export function withWaiting(path: string, data: unknown): unknown {
  const waiting = mine();
  if (waiting.length === 0) return data;
  const query = new URLSearchParams(path.split('?')[1]);
  const date = query.get('date');
  if (path.startsWith('/department-attendance/register?')) return register(data as Json, waiting.filter((w) => w.path.endsWith('/mark') && w.body.date === date));
  if (path.startsWith('/mall/grooming?')) return grooming(data as Json, waiting.filter((w) => w.path.startsWith('/mall/grooming/') && w.body.date === date));
  return data;
}

interface Entry { employeeId: number; status: string; notes?: string | null; halfDaySession?: string | null }
function register(data: Json, marks: Waiting[]): Json {
  if (marks.length === 0 || !Array.isArray(data?.records)) return data;
  const last = new Map(marks.flatMap((m) => (m.body.entries as Entry[]).map((e) => [e.employeeId, e] as const)));
  const records = (data.records as Entry[]).map((r) => (last.has(r.employeeId) ? { ...r, ...last.get(r.employeeId)! } : r));
  const n = (...s: string[]) => records.filter((r) => s.includes(r.status)).length;
  return { ...data, records, summary: { ...(data.summary as Json), present: n('present', 'holiday_present'), holidayPresent: n('holiday_present'), absent: n('absent'), halfDay: n('half_day'), onLeave: n('leave'), weeklyOff: n('weekly_off'), holiday: n('holiday'), notMarked: n('not_marked') } };
}

interface Groomed { employeeId: number; attendanceStatus: string; items: { key: string; status: string }[]; compliance: Json & { pending: number; isCompliant: boolean } }
function grooming(data: Json, marks: Waiting[]): Json {
  if (marks.length === 0 || !Array.isArray(data?.employees)) return data;
  const employees = (data.employees as Groomed[]).map((e) => {
    let items = e.items;
    for (const { path, body } of marks) {
      if (path.endsWith('/item')) { if (body.employeeId === e.employeeId) items = items.map((i) => (i.key === body.itemKey ? { ...i, status: String(body.status) } : i)); }
      else if ((body.employeeIds as number[]).includes(e.employeeId)) items = items.map((i) => (i.status === 'pending' && (!body.itemKey || i.key === body.itemKey) ? { ...i, status: 'completed' } : i));
    }
    if (items === e.items) return e;
    const checked = items.filter((i) => i.status === 'completed').length;
    const applicable = items.filter((i) => i.status !== 'not_applicable').length;
    const pending = applicable - checked;
    return { ...e, items, compliance: { ...e.compliance, checked, applicable, pending, isCompliant: pending === 0, label: `${checked}/${applicable} ${pending === 0 ? 'Compliant' : 'Pending'}` } };
  });
  return { ...data, employees, summary: { ...(data.summary as Json), compliant: employees.filter((e) => e.compliance.isCompliant).length, pendingEmployees: employees.filter((e) => e.compliance.pending > 0).length, pendingItems: employees.reduce((n, e) => n + e.compliance.pending, 0) } };
}

// ------------------------------------------------------------------ writing

export const canWait = (path: string) => MARKS.has(path);
/** Something older still waits: this mark must go after it, not before. */
export const mustWait = (path: string) => canWait(path) && mine().length > 0;

/** Null when it could not be kept (no room, or nobody is known to be signed in). */
export function keepMark(method: 'POST' | 'PUT', path: string, body: unknown): { queued: true } | null {
  const userId = me();
  if (!userId) return null;
  const mark: Waiting = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, userId, method, path, body: body as Json, at: Date.now() };
  if (!write(QUEUE, [...queue(), mark])) return null;
  changed();
  return { queued: true };
}
export const isQueued = (answer: unknown): boolean => Boolean(answer && typeof answer === 'object' && (answer as { queued?: boolean }).queued);

/** Names for a refused mark, from the page that is still kept on the phone. */
function describe(mark: Waiting): string {
  const ids = new Set(mark.path.endsWith('/mark') ? (mark.body.entries as Entry[]).map((e) => e.employeeId) : mark.path.endsWith('/item') ? [mark.body.employeeId as number] : (mark.body.employeeIds as number[]));
  const names = new Set<string>();
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(`${CACHE}/department-attendance/register?`) && !key.startsWith(`${CACHE}/mall/grooming?`)) continue;
      const data = read<{ data?: { records?: { employeeId: number; fullName: string }[]; employees?: { employeeId: number; fullName: string }[] } }>(key, {}).data;
      for (const p of data?.records ?? data?.employees ?? []) if (ids.has(p.employeeId)) names.add(p.fullName);
    }
  } catch { /* the number of people is enough */ }
  const who = names.size > 0 && names.size <= 3 ? [...names].join(', ') : `${ids.size} ${ids.size === 1 ? 'person' : 'people'}`;
  return `${mark.path.startsWith('/mall') ? 'Grooming' : 'Attendance'} of ${who}, ${String(mark.body.date)}`;
}
function refuse(mark: Waiting, reason: string): void {
  write(REFUSED, [...read<Refused[]>(REFUSED, []), { id: mark.id, userId: mark.userId, what: describe(mark), reason }].slice(-30));
}

let sending: Promise<void> | null = null;
/** Sends what waits, oldest first. Safe to call often, and in more than one tab. */
export function sendWaiting(send: (mark: Waiting, body: Json) => Promise<unknown>): Promise<void> {
  if (sending || mine().length === 0) return sending ?? Promise.resolve();
  const work = async () => {
    let any = false;
    for (let mark = mine()[0]; mark; mark = mine()[0]) {
      try {
        // The age, not the time: the clock of a phone is often wrong.
        const answer = (await send(mark, { ...mark.body, offlineSeconds: Math.max(0, Math.round((Date.now() - mark.at) / 1000)) })) as { skipped?: string[] } | undefined;
        if (answer?.skipped?.length) refuse(mark, `Somebody else changed this after you, so it was left as it is: ${answer.skipped.join(', ')}.`);
      } catch (error) {
        const refused = error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);
        if (!refused) break;
        refuse(mark, (error as ApiError).message);
      }
      any = true;
      const id = mark.id;
      write(QUEUE, queue().filter((w) => w.id !== id));
      changed();
    }
    if (any) window.dispatchEvent(new Event(SENT));
  };
  sending = (async () => {
    if (navigator.locks) await navigator.locks.request('wfm-offline-marks', { ifAvailable: true }, async (lock) => { if (lock) await work(); });
    else await work();
  })().catch(() => undefined).finally(() => { sending = null; });
  return sending;
}
