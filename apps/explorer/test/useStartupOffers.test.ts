// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { ref, reactive, nextTick } from 'vue';
import { usePersonalState } from '../app/composables/usePersonalState';
import { useStartupOffers, type StartupNav } from '../app/composables/useStartupOffers';

const qs = (q: Record<string, unknown>) => { const s = new URLSearchParams(q as Record<string, string>).toString(); return s ? `/?${s}` : '/'; };
function fakeNav(query: Record<string, unknown> = {}) {
  const route = reactive({ path: '/', query: { ...query } });
  const router: StartupNav['router'] = {
    resolve: (to) => typeof to === 'string' ? { fullPath: to, query: Object.fromEntries(new URL(to, 'http://x').searchParams) } : { fullPath: qs(to.query), query: to.query },
    replace: (to) => { route.query = { ...to.query }; },
  };
  return { route, router };
}
const settle = () => new Promise((r) => setTimeout(r, 250));

describe('useStartupOffers', () => {
  beforeEach(() => localStorage.clear());
  it('keeps recording the last view while an ignored resume offer is showing, and withdraws the offer on navigation', async () => {
    localStorage.setItem('verdant:fp', JSON.stringify({ hidden: [], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: '/?view=focus&t=public.rental', database: 'pagila' }));
    const fp = ref<string | null>('fp'); const personal = usePersonalState(fp, ref('pagila'));
    const nav = fakeNav();
    const offers = useStartupOffers(fp, personal, nav);
    await nextTick();
    expect(offers.notices.value.map((n) => n.id)).toEqual(['resume']);
    nav.route.query = { view: 'focus', t: 'public.film' };
    await nextTick();
    expect(personal.lastUrl.value).toBe('/?view=focus&t=public.film');
    expect(offers.notices.value).toEqual([]);
    await settle();
    expect(JSON.parse(localStorage.getItem('verdant:fp')!).lastUrl).toBe('/?view=focus&t=public.film');
  });
  it('resume still goes to the offered view after the current view has been recorded', async () => {
    localStorage.setItem('verdant:fp', JSON.stringify({ hidden: [], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: '/?view=focus&t=public.rental', database: 'pagila' }));
    const fp = ref<string | null>('fp'); const personal = usePersonalState(fp, ref('pagila'));
    const nav = fakeNav(); const offers = useStartupOffers(fp, personal, nav);
    await nextTick();
    expect(personal.lastUrl.value).toBe('/');
    offers.notices.value[0]!.action!.run();
    await nextTick();
    expect(nav.route.query).toEqual({ view: 'focus', t: 'public.rental' });
    expect(personal.lastUrl.value).toBe('/?view=focus&t=public.rental');
    await settle();
  });
  it('saves the last view for a new fingerprint while the import offer is ignored', async () => {
    localStorage.setItem('verdant:old', JSON.stringify({ hidden: ['x'], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null, database: 'pagila', updatedAt: 1 }));
    const fp = ref<string | null>('new'); const personal = usePersonalState(fp, ref('pagila'));
    const nav = fakeNav(); const offers = useStartupOffers(fp, personal, nav);
    await nextTick();
    expect(offers.notices.value.map((n) => n.id)).toEqual(['import']);
    expect(offers.notices.value[0]!.text).toBe('Import notes, hidden tables and dismissed findings from the most recent previous version of this schema?');
    nav.route.query = { view: 'focus', t: 'public.film' };
    await nextTick(); await settle();
    expect(JSON.parse(localStorage.getItem('verdant:new')!).lastUrl).toBe('/?view=focus&t=public.film');
    // The import offer is about notes, not the view, so it stays until answered.
    expect(offers.notices.value.map((n) => n.id)).toEqual(['import']);
  });
});
