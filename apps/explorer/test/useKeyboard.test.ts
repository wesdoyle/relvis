// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { installKeyboard, type KeyHandlers } from '../app/composables/useKeyboard';

const handlers = (paletteOpen = false) => ({ arrow: vi.fn(), enter: vi.fn(), escape: vi.fn(), depth: vi.fn(), fit: vi.fn(), map: vi.fn(), toggleHidden: vi.fn(), toggleAudit: vi.fn(), toggleJunction: vi.fn(), palette: vi.fn(), paletteOpen: () => paletteOpen }) satisfies KeyHandlers;
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = window) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); target.dispatchEvent(e); return e;
};
let off: (() => void) | null = null;
afterEach(() => { off?.(); off = null; document.body.innerHTML = ''; });

describe('installKeyboard', () => {
  it('routes keys and ignores typing targets (Review Focus 4)', () => {
    const h = handlers();
    off = installKeyboard(h);
    press('ArrowLeft'); expect(h.arrow).toHaveBeenCalledWith('left');
    press('+'); expect(h.depth).toHaveBeenCalledWith(1);
    press('k', { metaKey: true }); expect(h.palette).toHaveBeenCalled();
    const ta = document.createElement('textarea'); document.body.appendChild(ta); ta.focus();
    press('ArrowRight', {}, ta);
    expect(h.arrow).toHaveBeenCalledTimes(1);
  });
  it('maps every key in spec §9.2', () => {
    const h = handlers();
    off = installKeyboard(h);
    press('ArrowRight'); press('ArrowUp'); press('ArrowDown');
    expect(h.arrow.mock.calls.map((c) => c[0])).toEqual(['right', 'up', 'down']);
    press('Enter'); expect(h.enter).toHaveBeenCalledTimes(1);
    press('Escape'); expect(h.escape).toHaveBeenCalledTimes(1);
    press('='); press('-'); expect(h.depth.mock.calls.map((c) => c[0])).toEqual([1, -1]);
    press('f'); press('F', { shiftKey: true }); expect(h.fit).toHaveBeenCalledTimes(2);
    press('m'); expect(h.map).toHaveBeenCalledTimes(1);
    press('h'); expect(h.toggleHidden).toHaveBeenCalledTimes(1);
    press('a'); expect(h.toggleAudit).toHaveBeenCalledTimes(1);
    press('j'); expect(h.toggleJunction).toHaveBeenCalledTimes(1);
    press('K', { ctrlKey: true }); expect(h.palette).toHaveBeenCalledTimes(1);
  });
  it('prevents the default action only for handled keys', () => {
    off = installKeyboard(handlers());
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(press('x').defaultPrevented).toBe(false);
  });
  it('leaves browser shortcuts alone: letters with Cmd, Ctrl or Alt do nothing', () => {
    const h = handlers();
    off = installKeyboard(h);
    const e = press('f', { metaKey: true }); press('a', { ctrlKey: true }); press('m', { altKey: true });
    expect(h.fit).not.toHaveBeenCalled(); expect(h.toggleAudit).not.toHaveBeenCalled(); expect(h.map).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });
  it('ignores inputs, selects and contenteditable, but Cmd/Ctrl-K still toggles the palette there', () => {
    const h = handlers();
    off = installKeyboard(h);
    const input = document.createElement('input'); const sel = document.createElement('select'); const ed = document.createElement('div'); ed.contentEditable = 'true';
    document.body.append(input, sel, ed);
    for (const t of [input, sel, ed]) { press('f', {}, t); press('Escape', {}, t); press('ArrowLeft', {}, t); }
    expect(h.fit).not.toHaveBeenCalled(); expect(h.escape).not.toHaveBeenCalled(); expect(h.arrow).not.toHaveBeenCalled();
    press('k', { metaKey: true }, input); expect(h.palette).toHaveBeenCalledTimes(1);
  });
  it('does nothing but Cmd/Ctrl-K while the palette is open (the palette handles its own Esc)', () => {
    const h = handlers(true);
    off = installKeyboard(h);
    press('Escape'); press('ArrowDown'); press('a');
    expect(h.escape).not.toHaveBeenCalled(); expect(h.arrow).not.toHaveBeenCalled(); expect(h.toggleAudit).not.toHaveBeenCalled();
    press('k', { ctrlKey: true }); expect(h.palette).toHaveBeenCalledTimes(1);
  });
  it('ignores auto-repeat of Cmd/Ctrl-K so holding it does not flicker the palette', () => {
    const h = handlers();
    off = installKeyboard(h);
    press('k', { metaKey: true }); press('k', { metaKey: true, repeat: true });
    expect(h.palette).toHaveBeenCalledTimes(1);
  });
  it('leaves Enter and Space on buttons to the button', () => {
    const h = handlers();
    off = installKeyboard(h);
    const b = document.createElement('button'); const g = document.createElement('div'); g.setAttribute('role', 'button');
    const stage = document.createElement('section'); stage.className = 'stage'; stage.appendChild(g);
    document.body.append(b, stage);
    press('Enter', {}, b); press('Enter', {}, g);
    expect(h.enter).not.toHaveBeenCalled();
    press('ArrowLeft', {}, g); expect(h.arrow).toHaveBeenCalledWith('left');
  });
  it('stops routing after the returned uninstall runs', () => {
    const h = handlers();
    installKeyboard(h)();
    press('f'); expect(h.fit).not.toHaveBeenCalled();
  });
  it('falls back to the physical key for letters when the layout produces a non-ASCII character', () => {
    const h = handlers();
    off = installKeyboard(h);
    press('ф', { code: 'KeyA' }); press('é', { code: 'KeyF' }); press('ь', { code: 'KeyM' }); press('р', { code: 'KeyH' }); press('о', { code: 'KeyJ' });
    expect(h.toggleAudit).toHaveBeenCalledTimes(1); expect(h.fit).toHaveBeenCalledTimes(1); expect(h.map).toHaveBeenCalledTimes(1);
    expect(h.toggleHidden).toHaveBeenCalledTimes(1); expect(h.toggleJunction).toHaveBeenCalledTimes(1);
    press('q', { code: 'KeyA' }); // ASCII keys keep their layout meaning (AZERTY q on the A key)
    expect(h.toggleAudit).toHaveBeenCalledTimes(1);
  });
  it('arrows and letters act only from the page body or the canvas stage; Enter, Esc and Cmd-K act anywhere', () => {
    const h = handlers();
    off = installKeyboard(h);
    const stage = document.createElement('section'); stage.className = 'stage';
    const inStage = document.createElement('div'); inStage.tabIndex = 0; stage.appendChild(inStage);
    const aside = document.createElement('aside'); const btn = document.createElement('div'); btn.tabIndex = 0; aside.appendChild(btn);
    document.body.append(stage, aside);
    press('ArrowLeft', {}, document.body); press('f', {}, document.body);
    press('ArrowLeft', {}, inStage); press('f', {}, inStage);
    expect(h.arrow).toHaveBeenCalledTimes(2); expect(h.fit).toHaveBeenCalledTimes(2);
    press('ArrowLeft', {}, btn); press('f', {}, btn); press('a', {}, btn);
    expect(h.arrow).toHaveBeenCalledTimes(2); expect(h.fit).toHaveBeenCalledTimes(2); expect(h.toggleAudit).not.toHaveBeenCalled();
    press('Escape', {}, btn); press('Enter', {}, btn); press('k', { metaKey: true }, btn);
    expect(h.escape).toHaveBeenCalledTimes(1); expect(h.enter).toHaveBeenCalledTimes(1); expect(h.palette).toHaveBeenCalledTimes(1);
  });
});
