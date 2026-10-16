import { onBeforeUnmount, onMounted } from 'vue';
import type { Direction } from '../utils/spatialNav';

/** What the explorer's global keys (spec §9.2) do; `paletteOpen` reports whether the command palette has the keyboard. */
export interface KeyHandlers {
  arrow(dir: Direction): void; enter(): void; escape(): void; depth(delta: 1 | -1): void; fit(): void; map(): void;
  toggleHidden(): void; toggleAudit(): void; toggleJunction(): void; palette(): void; paletteOpen(): boolean;
}

/** Elements that take typed text: no explorer key fires while one has focus (except Cmd/Ctrl-K). */
function typing(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
/** Elements that act on Enter and Space themselves; the global Enter would otherwise act on the selection too. */
function activates(t: EventTarget | null): boolean {
  return t instanceof Element && !!t.closest('button, a[href], summary, [role="button"]');
}
/**
 * Arrows and character keys act on the canvas, so they are routed only from the page body or inside the canvas stage;
 * in the rail, inspector or top bar they belong to the focused control (or do nothing). Window and document count as
 * the body (events dispatched with no focused element).
 */
function canvasScope(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return true;
  return t === document.body || t === document.documentElement || !!t.closest('.stage');
}
/** The key's character, lower-cased; for a letter typed on a non-Latin layout, the Latin letter of the physical key. */
function keyChar(e: KeyboardEvent): string {
  if (e.key.length === 1 && e.key >= ' ' && e.key <= '~') return e.key.toLowerCase();
  const m = /^Key([A-Z])$/.exec(e.code ?? '');
  return m ? m[1]!.toLowerCase() : e.key.length === 1 ? e.key.toLowerCase() : '';
}
const ARROWS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

/** Installs the explorer's key bindings on `window`; returns the function that removes them. */
export function installKeyboard(h: KeyHandlers): () => void {
  const on = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    const ch = keyChar(e);
    if (mod && !e.altKey && ch === 'k') { e.preventDefault(); if (!e.repeat) h.palette(); return; }
    if (typing(e.target) || h.paletteOpen()) return;
    if (mod || e.altKey) return; // browser and OS shortcuts (Cmd-F, Ctrl-A, Alt-arrows) stay theirs
    let fn: (() => void) | undefined;
    const dir = ARROWS[e.key];
    if (e.key === 'Enter') fn = activates(e.target) ? undefined : h.enter;
    else if (e.key === 'Escape') fn = h.escape;
    else if (!canvasScope(e.target)) fn = undefined;
    else if (dir) fn = () => h.arrow(dir);
    else if (ch === '+' || ch === '=') fn = () => h.depth(1);
    else if (ch === '-' || ch === '_') fn = () => h.depth(-1);
    else fn = ({ f: h.fit, m: h.map, h: h.toggleHidden, a: h.toggleAudit, j: h.toggleJunction } as Record<string, (() => void) | undefined>)[ch];
    if (fn) { e.preventDefault(); fn(); }
  };
  window.addEventListener('keydown', on);
  return () => window.removeEventListener('keydown', on);
}

/** Installs the bindings for the lifetime of the calling component. */
export function useKeyboard(h: KeyHandlers): void {
  let off = () => {};
  onMounted(() => { off = installKeyboard(h); });
  onBeforeUnmount(() => off());
}
