import { describe, it, expect } from 'vitest';
import { ref } from 'vue';
import { beforeEach } from 'vitest';
import { createViewStore, resetViewStore, type PendingView } from '../app/utils/viewStore';

const known = { tables: new Set(['app.users', 'app.teams']), clusters: new Set(['app']) };
function setup() {
  const route = ref<Record<string, unknown>>({});
  const navs: Array<{ query: Record<string, string>; replace: boolean; settle: () => void }> = [];
  const pending = ref<PendingView | null>(null);
  const store = createViewStore({
    routeQuery: () => route.value, known: () => known, pending,
    navigate: (query, replace) => new Promise<void>((settle) => { navs.push({ query, replace, settle: () => { route.value = query; settle(); } }); }),
  });
  return { route, navs, pending, store };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createViewStore', () => {
  beforeEach(resetViewStore);
  it('a replace is visible in the state before the navigation lands (Enter right after an arrow key acts on the new selection)', async () => {
    const { navs, store } = setup();
    store.update({ sel: 'app.teams' }, { replace: true });
    expect(store.state.value.sel).toBe('app.teams');
    await tick();
    expect(navs).toHaveLength(1); expect(navs[0]!.replace).toBe(true);
    // A push issued while the replace is in flight builds on it, and starts only once the replace has landed (so the
    // replaced history entry keeps the new selection and back returns to it).
    store.update({ view: 'focus', t: store.state.value.sel });
    await tick();
    expect(navs).toHaveLength(1);
    navs[0]!.settle(); await tick();
    expect(navs[1]!.query).toMatchObject({ view: 'focus', t: 'app.teams', sel: 'app.teams' });
    expect(store.state.value).toMatchObject({ view: 'focus', t: 'app.teams' }); // the later update still pending
    navs[1]!.settle(); await tick();
    expect(store.state.value).toMatchObject({ view: 'focus', t: 'app.teams', sel: 'app.teams' });
  });
  it('clears the pending state when the last navigation settles, so later route changes (back) win', async () => {
    const { route, navs, pending, store } = setup();
    store.update({ sel: 'app.users' });
    await tick(); navs[0]!.settle(); await tick();
    expect(pending.value).toBeNull();
    route.value = { sel: 'app.teams' };
    expect(store.state.value.sel).toBe('app.teams');
  });
  it('a navigation that fails or is cancelled still clears the pending state', async () => {
    const { route, pending, store } = setup();
    const failing = createViewStore({ routeQuery: () => route.value, known: () => known, pending, navigate: () => Promise.reject(new Error('aborted')) });
    failing.update({ sel: 'app.users' });
    expect(failing.state.value.sel).toBe('app.users');
    await tick();
    expect(pending.value).toBeNull(); expect(store.state.value.sel).toBeNull();
  });
  it('pending state is parsed like a URL (normalised the same way)', () => {
    const { store } = setup();
    store.update({ view: 'focus', t: 'app.nowhere' });
    expect(store.state.value.view).toBe('map');
  });
});
