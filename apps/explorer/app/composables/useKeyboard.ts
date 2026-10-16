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
const ARROWS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

/** Installs the explorer's key bindings on `window`; returns the function that removes them. */
export function installKeyboard(h: KeyHandlers): () => void {
  const on = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!e.repeat) h.palette(); return; }
    if (typing(e.target) || h.paletteOpen()) return;
    if (mod || e.altKey) return; // browser and OS shortcuts (Cmd-F, Ctrl-A, Alt-arrows) stay theirs
    let fn: (() => void) | undefined;
    const dir = ARROWS[e.key];
    if (dir) fn = () => h.arrow(dir);
    else if (e.key === 'Enter') fn = activates(e.target) ? undefined : h.enter;
    else if (e.key === 'Escape') fn = h.escape;
    else if (e.key === '+' || e.key === '=') fn = () => h.depth(1);
    else if (e.key === '-' || e.key === '_') fn = () => h.depth(-1);
    else {
      const k = e.key.length === 1 ? e.key.toLowerCase() : '';
      fn = ({ f: h.fit, m: h.map, h: h.toggleHidden, a: h.toggleAudit, j: h.toggleJunction } as Record<string, (() => void) | undefined>)[k];
    }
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
