import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';

/**
 * A head's place while on duty, sent from their own phone. It is only read after the head turned it
 * on, and only between check-in and check-out; the server checks both again.
 */

export interface MyPlace { sharing: boolean | null; duty: 'on' | 'break' | 'off'; lastSentAt: string | null; everyMinutes: number }
interface State { mine: MyPlace | null; /** Why the last try did not work. */ problem: 'blocked' | 'no_signal' | null }

let state: State = { mine: null, problem: null };
let sending = false;
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((l) => l()); };

const readPlace = () => new Promise<GeolocationPosition>((resolve, reject) => {
  if (!('geolocation' in navigator)) { reject(Object.assign(new Error('none'), { code: 1 })); return; }
  navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 });
});

export async function refreshMyPlace(): Promise<void> {
  try { set({ mine: await api.get<MyPlace>('/head-location/mine') }); } catch { /* the next round tries again */ }
}

export async function sendMyPlace(): Promise<void> {
  if (sending || !state.mine?.sharing || state.mine.duty !== 'on') return;
  sending = true;
  try {
    const { coords } = await readPlace();
    const res = await api.post<{ saved: boolean; reason?: string }>('/head-location/point', { latitude: coords.latitude, longitude: coords.longitude, accuracyM: coords.accuracy });
    set({ problem: res.reason === 'not_exact' ? 'no_signal' : null });
    await refreshMyPlace();
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === 1) set({ problem: 'blocked' });
    else if (code === 2 || code === 3) set({ problem: 'no_signal' });
  } finally {
    sending = false;
  }
}

export async function shareMyPlace(on: boolean): Promise<void> {
  set({ mine: await api.post<MyPlace>('/head-location/sharing', { on }), problem: null });
  if (on) await sendMyPlace();
}

export const useMyPlace = (): State => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);

/** Runs once for the whole app while a head is signed in. */
export function useSendMyPlace(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) { set({ mine: null, problem: null }); return undefined; }
    const round = async () => { await refreshMyPlace(); if (document.visibilityState === 'visible') await sendMyPlace(); };
    void round();
    const timer = window.setInterval(() => void round(), 5 * 60_000);
    const onVisible = () => {
      const last = state.mine?.lastSentAt ? Date.parse(state.mine.lastSentAt) : 0;
      if (document.visibilityState === 'visible' && Date.now() - last > 2 * 60_000) void round();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [enabled]);
}
