import { api } from './api';
import { todayDateString } from './format';
import { isNative } from './native';

let done = false;
/** Puts the head's daily pages on the phone, so they also open where there is no internet. */
export function keepAppOnPhone(): void {
  if (done) return;
  done = true;
  window.setTimeout(async () => {
    try {
      const [section, , grooming] = await Promise.all([import('../pages/MySection'), import('../pages/mall/StaffGrooming'), import('../pages/mall/StaffGroomingChecklist')]);
      const { units } = await api.get<{ units: Parameters<typeof grooming.firstGroomingPath>[0][] }>('/store-org/my-section');
      const day = todayDateString();
      await api.get('/mall/structure').catch(() => undefined);
      for (const unit of units.slice(0, 8)) {
        await api.get(section.registerPath(unit, day)).catch(() => undefined);
        await api.get(grooming.firstGroomingPath(unit, day)).catch(() => undefined);
      }
      // The phone app carries its own files; the website keeps them in the browser.
      if (isNative || !('serviceWorker' in navigator)) return;
      const { active } = await navigator.serviceWorker.ready;
      const files = performance.getEntriesByType('resource').map((r) => new URL(r.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith('/assets/')).map((u) => u.href);
      active?.postMessage({ type: 'KEEP_FILES', urls: ['/', ...new Set(files)] });
    } catch { done = false; }
  }, 4000);
}
