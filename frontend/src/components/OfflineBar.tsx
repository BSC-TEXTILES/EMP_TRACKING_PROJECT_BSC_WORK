import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatTime } from '../lib/format';
import { offlineState, seenRefused, SENT, watchOffline } from '../lib/offline';
import { sendMarks } from '../lib/api';
import { Icon } from './icons';

/** Says plainly what is on the phone only, so nobody thinks unsent marks are already with the office. */
export function OfflineBar() {
  const { shownFrom, waiting, refused } = useSyncExternalStore(watchOffline, offlineState);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const go = () => void sendMarks();
    const seen = () => { if (document.visibilityState === 'visible') go(); };
    go();
    const timer = window.setInterval(go, 20_000);
    window.addEventListener('online', go);
    document.addEventListener('visibilitychange', seen);
    return () => { window.clearInterval(timer); window.removeEventListener('online', go); document.removeEventListener('visibilitychange', seen); };
  }, []);
  useEffect(() => {
    let timer = 0;
    const done = () => { if (offlineState().waiting > 0) return; setSent(true); window.clearTimeout(timer); timer = window.setTimeout(() => setSent(false), 5000); };
    window.addEventListener(SENT, done);
    return () => { window.removeEventListener(SENT, done); window.clearTimeout(timer); };
  }, []);

  if (refused.length > 0) {
    return (
      <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
        <p className="font-semibold">Not saved in the office</p>
        <ul className="mt-1 space-y-1">{refused.map((r) => <li key={r.id}><strong className="font-medium">{r.what}.</strong> {r.reason}</li>)}</ul>
        <button type="button" className="btn-secondary mt-2 min-h-11" onClick={seenRefused}>I have seen this</button>
      </div>
    );
  }
  if (waiting > 0 || shownFrom !== null) {
    return (
      <p role="status" className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
        <Icon name="alertTriangle" size={18} className="shrink-0" />
        <span>{waiting > 0
          ? <><strong className="font-semibold">No internet.</strong> {waiting === 1 ? '1 change is' : `${waiting} changes are`} saved on this phone and will be sent by themselves. Keep the app; do not sign out.</>
          : <><strong className="font-semibold">No internet.</strong> You see what was saved at {formatTime(new Date(shownFrom!).toISOString())}. You can still mark attendance and grooming.</>}</span>
      </p>
    );
  }
  return sent ? <p role="status" className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-900"><Icon name="check" size={18} />Everything is sent.</p> : null;
}
