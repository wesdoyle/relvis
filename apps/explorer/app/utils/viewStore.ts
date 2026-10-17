import { computed, type Ref } from 'vue';
import { parseViewState, serializeViewState, type ViewState } from './viewState';

/** A view update whose navigation has not landed yet: its query, and a sequence number identifying it. */
export interface PendingView { query: Record<string, string>; seq: number }
interface Known { tables: Set<string>; clusters: Set<string> }
let counter = 0;
// Navigations run one after another (shared by every store): a push started while a replace is in flight would make
// the router cancel the replace, leaving the previous history entry with the old selection, so Esc (back) would
// return to it.
let tail: Promise<unknown> = Promise.resolve();
/** Test hook: forget in-flight navigations. */
export function resetViewStore(): void { tail = Promise.resolve(); counter = 0; }

/**
 * View state read from the URL, plus the latest update while its navigation is in flight. Router navigation is
 * asynchronous, so without this a key that acts on the state right after another changed it (Enter pressed before an
 * arrow key's `router.replace` lands) would read the old state, and two quick updates would lose the first one's patch.
 * The pending query is parsed exactly like a URL. It is cleared when the latest navigation settles, whether it landed,
 * failed or was cancelled; from then on the route (including back and forward) is the state again. Navigations are
 * queued, each starting once the previous one has settled.
 */
export function createViewStore(o: {
  routeQuery: () => Record<string, unknown>;
  known: () => Known;
  pending: Ref<PendingView | null>;
  navigate: (query: Record<string, string>, replace: boolean) => Promise<unknown>;
}) {
  const parsed = computed(() => parseViewState(o.pending.value?.query ?? o.routeQuery(), o.known()));
  const state = computed(() => parsed.value.state);
  function update(patch: Partial<ViewState>, opts: { replace?: boolean } = {}) {
    const query = serializeViewState({ ...state.value, ...patch });
    const seq = ++counter;
    o.pending.value = { query, seq };
    const settle = () => { if (o.pending.value?.seq === seq) o.pending.value = null; };
    const nav = tail.then(() => o.navigate(query, !!opts.replace));
    tail = nav.then(settle, settle);
  }
  return { parsed, state, update };
}
