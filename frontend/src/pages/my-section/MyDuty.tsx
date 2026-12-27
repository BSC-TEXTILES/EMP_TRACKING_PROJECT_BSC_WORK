import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { formatTime } from '../../lib/format';
import { refreshMyPlace, sendMyPlace } from '../../lib/headLocation';
import { useAttendance } from '../../lib/useAttendance';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog } from '../../components/ui';

/** The head's own check-in and check-out, and whether their place is shared while on duty. */
export function MyDuty() {
  const { toast } = useToast();
  const { state, pending, act, refresh } = useAttendance({ poll: true });
  const [leaving, setLeaving] = useState(false);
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
      <ConfirmDialog open={leaving} onClose={() => setLeaving(false)} onConfirm={() => void run('check-out', 'Checked out.')} busy={pending !== null}
        title="Check out now?" description="Your working time stops and your location is no longer shared." confirmLabel="Check out" />
    </div>
  );
}
