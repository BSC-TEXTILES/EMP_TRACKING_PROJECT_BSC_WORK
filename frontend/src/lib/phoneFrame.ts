/**
 * Phones in "Desktop site" mode.
 *
 * With that browser setting on, Chrome ignores the page's viewport tag, lays the page out about
 * 980px wide like a computer and shrinks it, and the installed app inherits the setting. Nothing in
 * the page can switch it off, so the app is shown inside a same-origin frame as wide as the phone's
 * screen and enlarged to fill it: every phone layout then applies as usual.
 */

type FrameWindow = Window & { __phoneFrame?: boolean };

/** The outer window, when this page is running inside the phone frame. */
export function frameHost(): Window | null {
  try {
    return window.parent !== window && (window.parent as FrameWindow).__phoneFrame ? window.parent : null;
  } catch {
    return null; // another site's frame
  }
}

export function needsPhoneFrame(): boolean {
  if (window.parent !== window || navigator.maxTouchPoints < 1) return false;
  const { width, height } = window.screen;
  const laidOut = document.documentElement.clientWidth;
  return Math.min(width, height) < 600 && laidOut >= 900 && laidOut > width * 1.3;
}

/** Shows the app in the frame. `fallback` starts it the ordinary way if the frame is refused. */
export function mountPhoneFrame(fallback: () => void): void {
  const host = window as FrameWindow;
  host.__phoneFrame = true;
  const frame = document.createElement('iframe');
  frame.title = document.title;
  frame.allow = 'camera; microphone; geolocation; display-capture; autoplay; fullscreen; clipboard-read; clipboard-write; screen-wake-lock; web-share';
  frame.style.cssText = 'position:fixed;top:0;left:0;border:0;transform-origin:0 0';
  const fit = () => {
    const width = window.screen.width;
    const scale = document.documentElement.clientWidth / width;
    frame.style.width = `${width}px`;
    frame.style.height = `${100 / scale}%`;
    frame.style.transform = `scale(${scale})`;
  };
  // A push notification may reach the outer page; the app listens inside.
  const forward = (event: MessageEvent) => {
    frame.contentWindow?.navigator.serviceWorker?.dispatchEvent(new MessageEvent('message', { data: event.data }));
  };
  const loaded = () => {
    let shown = false;
    try { shown = Boolean(frame.contentDocument?.getElementById('root')); } catch { /* refused */ }
    if (shown) return;
    window.removeEventListener('resize', fit);
    navigator.serviceWorker?.removeEventListener('message', forward);
    frame.remove();
    host.__phoneFrame = false;
    fallback();
  };
  fit();
  window.addEventListener('resize', fit);
  navigator.serviceWorker?.addEventListener('message', forward);
  navigator.serviceWorker?.startMessages();
  frame.addEventListener('load', loaded, { once: true });
  frame.src = window.location.href;
  document.body.append(frame);
}

/** Keeps the outer address on the page being shown, so a refresh stays there. */
export function followAddress(host: Window): void {
  const copy = () => { if (host.location.href !== window.location.href) host.history.replaceState(host.history.state, '', window.location.href); };
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = window.history[name].bind(window.history);
    window.history[name] = (...args: Parameters<History['pushState']>) => { original(...args); copy(); };
  }
  window.addEventListener('popstate', copy);
  copy();
}
