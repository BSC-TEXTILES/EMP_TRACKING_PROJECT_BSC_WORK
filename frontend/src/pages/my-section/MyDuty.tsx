import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { refreshMyPlace, sendMyPlace, shareMyPlace, useMyPlace } from '../../lib/headLocation';
import { useAttendance } from '../../lib/useAttendance';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog } from '../../components/ui';

/** The head's own check-in and check-out, and whether their place is shared while on duty. */
export function MyDuty() {
  const { toast } = useToast();
  const { state, pending, act, refresh } = useAttendance({ poll: true });
  const { mine, problem } = useMyPlace();
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  useSocketEvent('attendance:update', () => { void refresh(); void refreshMyPlace(); });

  if (!state) return null;
  const working = state.canCheckOut;
  const run = async (action: 'check-in' | 'check-out' | 'break/end', done: string) => {
    try {
      await act(action);
      toast(done, 'success');
      setLeaving(false);
      await refreshMyPlace();
      if (action !== 'check-out') void sendMyPlace();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  const share = async (on: boolean) => {
    setBusy(true);
    try { await shareMyPlace(on); } catch (err) { toast(errorMessage(err), 'error'); } finally { setBusy(false); }
  };

  return (
    <div className="card divide-y divide-ink-100">
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-ink-900">{state.isOnBreak ? 'You are on a break' : working ? 'You are checked in' : state.checkOutAt ? 'You are checked out' : 'You are not checked in'}</p>
          <p className="text-sm text-ink-600">{working ? `Since ${formatTime(state.checkInAt)}` : state.checkOutAt ? `At ${formatTime(state.checkOutAt)}` : 'Check in when you start work.'}</p>
        </div>
        {state.isOnBreak ? <button type="button" className="btn-primary min-h-11 shrink-0" disabled={pending !== null} onClick={() => void run('break/end', 'Break ended.')}>End break</button>
          : working ? <button type="button" className="btn-secondary min-h-11 shrink-0" disabled={pending !== null} onClick={() => setLeaving(true)}>Check out</button>
          : state.canCheckIn && <button type="button" className="btn-primary min-h-11 shrink-0" disabled={pending !== null} onClick={() => void run('check-in', 'Checked in.')}>{pending ? 'Checking in…' : 'Check in'}</button>}
      </div>
      {mine && (mine.sharing === null ? (
        <div className="space-y-3 px-4 py-3.5">
          <div>
            <p className="text-base font-semibold text-ink-900">Share your location while you work?</p>
            <p className="mt-1 text-sm text-ink-700">Your store managers, HR and the Super Admin can then see whether you are in the store. This phone sends it every {mine.everyMinutes} minutes while the app is open, only between check-in and check-out, and never during a break. You can turn it off here at any time.</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-secondary min-h-11" disabled={busy} onClick={() => void share(false)}>Not now</button>
            <button type="button" className="btn-primary min-h-11" disabled={busy} onClick={() => void share(true)}>Share location</button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3 px-4 py-2">
          <div className="min-w-0 flex-1 text-sm">
            {!mine.sharing ? <p className="text-ink-700">Your location is not shared.</p>
              : problem === 'blocked' ? <p className="font-medium text-red-700">This phone blocks the location. Allow location for this app in the phone settings, then try again.</p>
              : problem === 'no_signal' ? <p className="font-medium text-amber-800">No location signal right now. It is tried again in a few minutes.</p>
              : mine.duty === 'on' ? <p className="text-ink-700">Location shared while you work{mine.lastSentAt ? `, last sent ${formatTime(mine.lastSentAt)}` : ''}.</p>
              : <p className="text-ink-700">Location is shared only while you are checked in.</p>}
          </div>
          {mine.sharing && problem && <button type="button" className="min-h-11 shrink-0 px-2 text-sm font-medium text-brand-700" onClick={() => void sendMyPlace()}>Try again</button>}
          <button type="button" className="min-h-11 shrink-0 px-2 text-sm font-medium text-brand-700" disabled={busy} onClick={() => void share(!mine.sharing)}>{mine.sharing ? 'Turn off' : 'Turn on'}</button>
        </div>
      ))}
      <ConfirmDialog open={leaving} onClose={() => setLeaving(false)} onConfirm={() => void run('check-out', 'Checked out.')} busy={pending !== null}
        title="Check out now?" description="Your working time stops and your location is no longer shared." confirmLabel="Check out" />
    </div>
  );
}
