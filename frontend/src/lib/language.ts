import { api } from './api';

export type Language = 'en' | 'kn';
const KEY = 'wfm_language';
const SAVED = 'wfm_language_saved';
/** What people wrote to each other is never touched. */
const HANDS_OFF = 'script,style,textarea,[contenteditable],[translate="no"],code,svg';
const OWN_WORDS = /^\/(chat|mailbox)(\/|$)/;
const NAMES = ['placeholder', 'aria-label', 'title', 'alt'];

export function language(): Language {
  try { return localStorage.getItem(KEY) === 'kn' ? 'kn' : 'en'; } catch { return 'en'; }
}

/** Chosen for this phone; the reminders written for this person follow it too. */
export async function chooseLanguage(next: Language, signedIn: boolean): Promise<void> {
  try { localStorage.setItem(KEY, next); localStorage.removeItem(SAVED); } catch { /* storage unavailable */ }
  if (signedIn) await saveLanguage(0).catch(() => undefined);
  window.location.reload();
}

/** Also for a choice made on the sign-in page, before we knew who it was. */
export async function saveLanguage(userId: number): Promise<void> {
  const mark = `${userId}:${language()}`;
  if (localStorage.getItem(SAVED) === mark || (userId && language() === 'en' && !localStorage.getItem(KEY))) return;
  await api.post('/me/language', { language: language() });
  localStorage.setItem(SAVED, mark);
}

/**
 * Puts the words on the page into Kannada after the page has written them. Only the visible
 * text changes: what is typed, sent and stored stays exactly as before.
 */
export async function startLanguage(): Promise<void> {
  if (language() !== 'kn') return;
  const { words, patterns } = await import('./kannada');
  document.documentElement.lang = 'kn';
  const say = (text: string): string | null => {
    const core = text.trim();
    if (!core || !/[A-Za-z]{2}/.test(core)) return null;
    const flat = core.replace(/\s+/g, ' ');
    let out = words.get(flat);
    if (out === undefined) for (const [p, to] of patterns) if (p.test(flat)) { out = flat.replace(p, to); break; }
    return out === undefined ? null : text.replace(core, () => out!);
  };
  const text = (node: Text) => {
    const parent = node.parentElement;
    if (!parent || parent.closest(HANDS_OFF)) return;
    // An option without a value sends its own text.
    if (parent instanceof HTMLOptionElement && !parent.hasAttribute('value')) return;
    const next = say(node.data);
    if (next !== null && next !== node.data) node.data = next;
  };
  const names = (el: Element) => {
    if (el.closest('[translate="no"]')) return;
    for (const name of NAMES) {
      const now = el.getAttribute(name);
      const next = now && say(now);
      if (next && next !== now) el.setAttribute(name, next);
    }
  };
  const walk = (root: Node) => {
    if (OWN_WORDS.test(location.pathname)) return;
    if (root instanceof Text) { text(root); return; }
    if (!(root instanceof Element)) return;
    names(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      if (walker.currentNode instanceof Text) text(walker.currentNode);
      else names(walker.currentNode as Element);
    }
  };
  walk(document.body);
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (c.type === 'childList') c.addedNodes.forEach(walk);
      else if (c.type === 'characterData') walk(c.target);
      else if (!OWN_WORDS.test(location.pathname)) names(c.target as Element);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: NAMES });
}
