import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { formatDate, todayDateString } from '../lib/format';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useLocationScope } from '../contexts/LocationContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Field, hasOpenDialog, Modal } from './ui';
import { Icon } from './icons';

interface Someone { id: number; code: string; name: string; place: string; store: string }
interface Alerts {
  date: string; weekend: [string, string]; moreThan: number;
  long: (Someone & { days: number; since: string; asked: boolean })[];
  often: (Someone & { days: number })[];
  away: (Someone & { days: number; since: string; kind: 'absent' | 'leave' })[];
  weekendOff: (Someone & { dates: { date: string; what: 'off' | 'absent' | 'leave' }[] })[];
}

const FIRST = 6;
const WHAT = { off: 'weekly off', absent: 'absent', leave: 'on leave' };
const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/** People who are away too much. Opens by itself once a day; after that the line on top opens it. */
export function AttendanceAlerts({ onLong }: { onLong?: (count: number) => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [asking, setAsking] = useState<Alerts['long'][number] | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const { selectedLocationId } = useLocationScope();
  const [data, setData] = useState<Alerts | null>(null);
  // The Super Admin only gets the number of long absences; the stores follow up on the names.
  const quiet = user?.roleSlug === 'super_admin';
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<string[]>([]);
  const seenKey = `attendance_alerts_${user?.id}`;

  const load = useCallback(async () => {
    // Extra information: a problem here must not get in the way of the page.
    const next = await api.get<Alerts>('/attendance-reports/alerts').catch(() => null);
    setData(next);
    if (next) onLong?.(next.long.length);
  }, [onLong]);
  useEffect(() => { void load(); }, [load, selectedLocationId]);
  useSocketEvent('leave:updated', () => void load());

  const ask = async () => {
    if (!asking) return;
    setBusy(true);
    try {
      const { sentTo } = await api.post<{ sentTo: string }>(`/attendance-reports/alerts/${asking.id}/query`, { note: note.trim() || null });
      toast(`Sent to ${sentTo}.`, 'success');
      setAsking(null); setNote('');
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const lists = !data ? [] : [
    { key: 'long', title: 'Absent for a week or more', urgent: true, rows: data.long.map((p) => ({ ...p, text: days(p.days), detail: `Since ${formatDate(p.since)}` })) },
    { key: 'often', title: `Absent more than ${data.moreThan} days this month`, urgent: true, rows: data.often.map((p) => ({ ...p, text: days(p.days), detail: '' })) },
    { key: 'away', title: 'Away more than 1 day in a row', urgent: false, rows: data.away.map((p) => ({ ...p, text: p.kind === 'leave' ? 'On leave' : 'Absent', detail: `${p.days} days in a row` })) },
    { key: 'weekend', title: 'Off or absent on Saturday or Sunday', urgent: false, rows: data.weekendOff.map((p) => ({ ...p, text: p.dates.map((d) => (d.date === data.weekend[0] ? 'Saturday' : 'Sunday')).join(', '), detail: [...new Set(p.dates.map((d) => WHAT[d.what]))].join(', ') })) },
  ].filter((l) => l.rows.length > 0);
  const some = !quiet && lists.length > 0;

  useEffect(() => {
    if (!some) return undefined;
    const today = todayDateString();
    let seen: string | null = today;
    try { seen = localStorage.getItem(seenKey); } catch { /* private window: only the line on top */ }
    if (seen === today) return undefined;
    // Never on top of something the person already opened.
    const timer = window.setTimeout(() => {
      if (hasOpenDialog()) return;
      try { localStorage.setItem(seenKey, today); } catch { /* as above */ }
      setOpen(true);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [some, seenKey]);

  if (!data || !some) return null;
  const urgent = lists.some((l) => l.urgent);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`flex min-h-14 w-full items-center gap-3 rounded-lg border px-4 py-3 text-left ${urgent ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
        <Icon name="alertTriangle" size={20} className="shrink-0" />
        <span className="min-w-0 flex-1 text-sm">
          {lists.map((l) => <span key={l.key} className="block"><strong className="font-semibold tabular-nums">{l.rows.length}</strong> <span>{l.title}</span></span>)}
        </span>
        <Icon name="chevronRight" size={18} className="shrink-0" />
      </button>
      {open && (
        <Modal open size="md" onClose={() => setOpen(false)} title="Employees who are away" description={formatDate(data.date)}>
          <div className="touch space-y-5">
            {lists.map((l) => {
              const rows = all.includes(l.key) ? l.rows : l.rows.slice(0, FIRST);
              return (
                <section key={l.key}>
                  <h3 className={`mb-1 text-sm font-semibold ${l.urgent ? 'text-red-800' : 'text-ink-900'}`}><span>{l.title}</span> <span className="tabular-nums">({l.rows.length})</span></h3>
                  <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
                    {rows.map((p) => (
                      <li key={p.id} className="px-3 py-2.5">
                       <div className="flex items-center gap-3">
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-medium text-ink-900">{p.name}</span>
                          <span className="block break-words text-xs text-ink-600">{[p.code, p.place, !user?.headView && p.store].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-sm font-semibold text-ink-900">{p.text}</span>
                          {p.detail && <span className="block text-xs text-ink-600">{p.detail}</span>}
                        </span>
                       </div>
                        {l.key === 'long' && (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            {'asked' in p && p.asked ? <span className="text-sm text-amber-800">Query sent, waiting for an answer</span>
                              : <button type="button" className="btn-secondary" onClick={() => { setOpen(false); setAsking(data.long.find((x) => x.id === p.id) ?? null); }}>Raise a query</button>}
                            {user?.headView && <Link to={`/my-section/team?resigned=${p.id}`} className="btn-secondary" onClick={() => setOpen(false)}>Left the company</Link>}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                  {l.rows.length > rows.length && <button type="button" className="btn-ghost mt-1" onClick={() => setAll((a) => [...a, l.key])}>Show all {l.rows.length}</button>}
                </section>
              );
            })}
            <div className="flex flex-wrap justify-end gap-2">
              <Link to="/attendance-report" className="btn-secondary" onClick={() => setOpen(false)}>Attendance report</Link>
              <button type="button" className="btn-primary" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
        </Modal>
      )}
      {asking && (
        <Modal open size="sm" onClose={() => setAsking(null)} title={`Ask about ${asking.name}`} description={user?.headView ? 'Goes to the HR of your store.' : 'Goes to the head of their department.'}>
          <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
            <p className="text-sm text-ink-800">Absent for {asking.days} days, since {formatDate(asking.since)}. Did they leave the company, or is there a reason?</p>
            <Field label="More information (optional)"><textarea className="input min-h-20" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setAsking(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send query'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
