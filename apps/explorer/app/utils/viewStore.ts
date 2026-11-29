import { computed, type Ref } from 'vue';
import { parseViewState, serializeViewState, type ViewState } from './viewState';

/** A view update whose navigation has not landed yet: its query, and a sequence number identifying it. */
export interface PendingView { query: Record<string, string>; seq: number }
interface Known { tables: Set<string>; clusters: Set<string> }
let counter = 0;
// Navigations run one after another: a push started while a replace is in flight would make the router cancel the
// replace, leaving the previous history entry with the old selection, so Esc (back) would return to it.
let tail: Promise<unknown> = Promise.resolve();
/** Test hook: forget in-flight navigations. */
export function resetViewStore(): void { tail = Promise.resolve(); counter = 0; }

/**
 * View state read from the URL, plus the latest update while its navigation is in flight: router navigation is
 * asynchronous, so without this a key acting right after another changed the state (Enter before an arrow key's replace
 * lands) would read the old state. The pending query is cleared when the navigation settles, landed or not; from then
 * on the route (including back and forward) is the state again.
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
