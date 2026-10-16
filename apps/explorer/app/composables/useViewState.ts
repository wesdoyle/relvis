import { parseViewState, serializeViewState, type ViewState } from '~/utils/viewState';

export function useViewState() {
  const route = useRoute(); const router = useRouter();
  const { doc } = useSchemaDocument();
  const known = computed(() => ({ tables: new Set(doc.value?.catalog.tables.map((t) => t.id) ?? []), clusters: new Set(doc.value?.analysis.clusters.map((c) => c.id) ?? []) }));
  const parsed = computed(() => parseViewState(route.query as Record<string, unknown>, known.value));
  const state = computed(() => parsed.value.state);
  const notices = computed(() => (doc.value ? parsed.value.notices : []));
  function update(patch: Partial<ViewState>, opts: { replace?: boolean } = {}) {
    if (!doc.value) return;
    const next = { ...state.value, ...patch };
    const query = serializeViewState(next);
    // The explicit path keeps whichever alias the page was loaded under (`/` or `/index.html`): a static site opened
    // from disk must stay on index.html, and a query-only location would resolve to the route's primary path `/`.
    const to = { path: route.path, query };
    void (opts.replace ? router.replace(to) : router.push(to));
  }
  function focus(tableId: string) { update({ view: 'focus', t: tableId, sel: tableId, c: null }); }
  function toMap() { update({ view: 'map', t: null, sel: null }); }
  return { state, notices, update, focus, toMap };
}
