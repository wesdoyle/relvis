// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import { usePersonalState } from '../app/composables/usePersonalState';
import { useTheme } from '../app/composables/useTheme';
describe('usePersonalState', () => {
  it('persists per fingerprint and reloads', async () => {
    localStorage.clear();
    const fp = ref<string | null>('abc');
    const a = usePersonalState(fp); a.toggleHidden('t1'); a.setNote('t1', 'hello'); a.toggleFold('t2');
    await new Promise((r) => setTimeout(r, 250));
    expect(JSON.parse(localStorage.getItem('verdant:abc')!)).toMatchObject({ hidden: ['t1'], notes: { t1: 'hello' }, unfolded: ['t2'] });
    const b = usePersonalState(ref('abc')); await nextTick();
    expect(b.hidden.value.has('t1')).toBe(true); expect(b.notes.value['t1']).toBe('hello');
  });
  it('switching fingerprint starts clean and lists previous keys', async () => {
    localStorage.clear(); localStorage.setItem('verdant:old', JSON.stringify({ hidden: ['x'], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null, database: 'db' }));
    const s = usePersonalState(ref('new'), ref('db')); await nextTick();
    expect(s.hidden.value.size).toBe(0); expect(s.previousKeys()).toEqual(['old']); expect(s.fresh.value).toBe(true);
    s.importFrom('old'); expect(s.hidden.value.has('x')).toBe(true);
    await new Promise((r) => setTimeout(r, 250)); // let the debounced save of the import land before the next test clears storage
  });
  it('persists pins, cluster names, view settings and the last URL, and excludes the theme key from previous keys', async () => {
    localStorage.clear(); localStorage.setItem('verdant:theme', 'dark');
    const a = usePersonalState(ref('fp1'), ref('db'));
    a.togglePinned('p'); a.renameCluster('app', 'Application'); a.setShowHidden(true); a.toggleRailCluster('app'); a.setPanel('left', false); a.setLastUrl('/?view=map');
    await new Promise((r) => setTimeout(r, 250));
    const b = usePersonalState(ref('fp1'));
    expect([...b.pinned.value]).toEqual(['p']); expect(b.clusterNames.value).toEqual({ app: 'Application' }); expect(b.showHidden.value).toBe(true);
    expect([...b.railCollapsed.value]).toEqual(['app']); expect(b.leftOpen.value).toBe(false); expect(b.rightOpen.value).toBe(true); expect(b.lastUrl.value).toBe('/?view=map');
    expect(b.fresh.value).toBe(false);
    expect(usePersonalState(ref('other'), ref('db')).previousKeys()).toEqual(['fp1']);
  });
  it('offers an import only from state saved for the same database name', async () => {
    localStorage.clear();
    const entry = (database: string | undefined, updatedAt: number) => JSON.stringify({ hidden: ['x'], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null, updatedAt, ...(database ? { database } : {}) });
    localStorage.setItem('verdant:pagila1', entry('pagila', 1));
    localStorage.setItem('verdant:synth', entry('synthetic', 3));
    localStorage.setItem('verdant:legacy', entry(undefined, 2));
    expect(usePersonalState(ref('pagila2'), ref('pagila')).previousKeys()).toEqual(['pagila1']);
    expect(usePersonalState(ref('synth2'), ref('synthetic')).previousKeys()).toEqual(['synth']);
    expect(usePersonalState(ref('other'), ref('unrelated')).previousKeys()).toEqual([]);
    // The name is written with the state.
    const s = usePersonalState(ref('pagila2'), ref('pagila')); s.toggleHidden('t');
    await new Promise((r) => setTimeout(r, 250));
    expect(JSON.parse(localStorage.getItem('verdant:pagila2')!).database).toBe('pagila');
  });
  it('an empty note or cluster name removes the entry; malformed stored JSON loads as empty', async () => {
    localStorage.clear(); localStorage.setItem('verdant:bad', '{"hidden":"nope","notes":[1]}');
    const s = usePersonalState(ref('bad')); expect(s.hidden.value.size).toBe(0); expect(s.notes.value).toEqual({});
    s.setNote('t', 'x'); s.setNote('t', '  '); expect(s.notes.value).toEqual({}); s.renameCluster('c', 'N'); s.renameCluster('c', ''); expect(s.clusterNames.value).toEqual({});
  });
  it('keeps working in memory when storage is unavailable', async () => {
    const orig = Object.getOwnPropertyDescriptor(window, 'localStorage')!;
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
    try {
      const s = usePersonalState(ref('abc')); expect(s.available).toBe(false);
      s.toggleHidden('t'); s.setNote('t', 'n'); await new Promise((r) => setTimeout(r, 250));
      expect(s.hidden.value.has('t')).toBe(true); expect(s.previousKeys()).toEqual([]);
    } finally { Object.defineProperty(window, 'localStorage', orig); }
  });
});
describe('usePersonalState saving', () => {
  it('sets saveFailed when a write throws (quota) and clears it on the next success', async () => {
    localStorage.clear();
    const s = usePersonalState(ref('q'));
    const spy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    s.toggleHidden('a'); await new Promise((r) => setTimeout(r, 250));
    expect(s.saveFailed.value).toBe(true); expect(s.hidden.value.has('a')).toBe(true);
    spy.mockRestore();
    s.toggleHidden('b'); await new Promise((r) => setTimeout(r, 250));
    expect(s.saveFailed.value).toBe(false); expect(JSON.parse(localStorage.getItem('verdant:q')!).hidden).toEqual(['a', 'b']);
  }, 30_000);
  it('caps notes at 10,000 characters', () => {
    const s = usePersonalState(ref('n')); s.setNote('t', 'x'.repeat(10_050)); expect(s.notes.value['t']!.length).toBe(10_000);
  });
  it('flush() writes a pending change immediately; pagehide and hidden visibility flush', async () => {
    localStorage.clear();
    const s = usePersonalState(ref('f1')); s.toggleHidden('a');
    expect(localStorage.getItem('verdant:f1')).toBeNull();
    s.flush(); expect(JSON.parse(localStorage.getItem('verdant:f1')!).hidden).toEqual(['a']);
    s.toggleHidden('b'); window.dispatchEvent(new Event('pagehide')); expect(JSON.parse(localStorage.getItem('verdant:f1')!).hidden).toEqual(['a', 'b']);
    s.toggleHidden('c'); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange')); expect(JSON.parse(localStorage.getItem('verdant:f1')!).hidden).toEqual(['a', 'b', 'c']);
    delete (document as unknown as Record<string, unknown>).visibilityState;
  });
  it('a pending edit is written to the old key when the fingerprint changes, and the new schema starts clean', async () => {
    localStorage.clear();
    const fp = ref<string | null>('old'); const s = usePersonalState(fp);
    s.toggleHidden('a'); fp.value = 'new'; await nextTick();
    expect(JSON.parse(localStorage.getItem('verdant:old')!).hidden).toEqual(['a']);
    expect(s.hidden.value.size).toBe(0); await new Promise((r) => setTimeout(r, 250));
    expect(localStorage.getItem('verdant:new')).toBeNull();
  });
});
describe('useTheme', () => {
  it('cycles system, dark, light, system; sets data-theme and remembers it', async () => {
    localStorage.clear(); document.documentElement.removeAttribute('data-theme');
    const t = useTheme(); expect(t.theme.value).toBe('system'); expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    t.cycle(); await nextTick(); expect(t.theme.value).toBe('dark'); expect(document.documentElement.getAttribute('data-theme')).toBe('dark'); expect(localStorage.getItem('verdant:theme')).toBe('dark');
    t.cycle(); await nextTick(); expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(useTheme().theme.value).toBe('light');
    t.cycle(); await nextTick(); expect(t.theme.value).toBe('system'); expect(document.documentElement.hasAttribute('data-theme')).toBe(false); expect(localStorage.getItem('verdant:theme')).toBeNull();
  });
});
describe('usePersonalState dismissed findings', () => {
  const settle = () => new Promise((r) => setTimeout(r, 250));
  it('dismiss persists under the fingerprint key, a reload restores it, restore removes it, another fingerprint starts with none', async () => {
    localStorage.clear();
    const a = usePersonalState(ref('fpd'), ref('db'));
    a.dismiss('unused-table:p.x');
    expect(a.dismissedSet.value.has('unused-table:p.x')).toBe(true);
    await settle();
    expect(JSON.parse(localStorage.getItem('verdant:fpd')!).dismissed).toEqual(['unused-table:p.x']);
    const b = usePersonalState(ref('fpd'), ref('db'));
    expect([...b.dismissedSet.value]).toEqual(['unused-table:p.x']);
    b.restore('unused-table:p.x');
    expect(b.dismissedSet.value.size).toBe(0);
    await settle();
    expect(JSON.parse(localStorage.getItem('verdant:fpd')!).dismissed).toEqual([]);
    a.dismiss('unused-table:p.y'); await settle();
    expect(usePersonalState(ref('other-fp'), ref('db')).dismissedSet.value.size).toBe(0);
  });
  it('entries saved before dismissals existed load with none; an import copies dismissals', async () => {
    localStorage.clear();
    localStorage.setItem('verdant:old1', JSON.stringify({ hidden: [], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null, database: 'db' }));
    expect(usePersonalState(ref('old1'), ref('db')).dismissedSet.value.size).toBe(0);
    localStorage.setItem('verdant:old2', JSON.stringify({ hidden: [], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null, database: 'db', dismissed: ['unused-index:p.x.i', 3] }));
    const s = usePersonalState(ref('new1'), ref('db'));
    s.importFrom('old2');
    expect([...s.dismissedSet.value]).toEqual(['unused-index:p.x.i']);
    await settle();
    expect(JSON.parse(localStorage.getItem('verdant:new1')!).dismissed).toEqual(['unused-index:p.x.i']);
  });
  it('remembers the right panel tab', async () => {
    localStorage.clear();
    const a = usePersonalState(ref('tab'));
    expect(a.rightTab.value).toBe('inspector');
    a.setRightTab('findings'); await settle();
    expect(usePersonalState(ref('tab')).rightTab.value).toBe('findings');
    localStorage.setItem('verdant:tab2', JSON.stringify({ rightTab: 'bogus' }));
    expect(usePersonalState(ref('tab2')).rightTab.value).toBe('inspector');
  });
});
