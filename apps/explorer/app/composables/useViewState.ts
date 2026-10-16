import { createViewStore, type PendingView } from '~/utils/viewStore';
import type { ViewState } from '~/utils/viewState';

export function useViewState() {
  const route = useRoute(); const router = useRouter();
  const { doc } = useSchemaDocument();
  const known = computed(() => ({ tables: new Set(doc.value?.catalog.tables.map((t) => t.id) ?? []), clusters: new Set(doc.value?.analysis.clusters.map((c) => c.id) ?? []) }));
  // Shared by every caller, so an update made in one component is visible in all of them before its navigation lands.
  const pending = useState<PendingView | null>('flowerd:pending-view', () => null);
  const store = createViewStore({
    routeQuery: () => route.query as Record<string, unknown>, known: () => known.value, pending,
    // The explicit path keeps whichever alias the page was loaded under (`/` or `/index.html`): a static site opened
    // from disk must stay on index.html, and a query-only location would resolve to the route's primary path `/`.
    navigate: (query, replace) => (replace ? router.replace({ path: route.path, query }) : router.push({ path: route.path, query })),
  });
  const state = store.state;
  const notices = computed(() => (doc.value ? store.parsed.value.notices : []));
  function update(patch: Partial<ViewState>, opts: { replace?: boolean } = {}) {
    if (!doc.value) return;
    store.update(patch, opts);
  }
  function focus(tableId: string) { update({ view: 'focus', t: tableId, sel: tableId, c: null }); }
  function toMap() { update({ view: 'map', t: null, sel: null }); }
  return { state, notices, update, focus, toMap };
}
