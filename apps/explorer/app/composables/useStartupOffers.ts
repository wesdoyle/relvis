import { computed, ref, watch, type Ref } from 'vue';
import { shouldOfferResume } from '~/utils/viewState';
import type { NoticeItem } from '~/components/Notices.vue';
import type { usePersonalState } from './usePersonalState';

/** The parts of the route and router the offers use (injectable for tests). */
export interface StartupNav {
  route: { path: string; query: Record<string, unknown> };
  router: { resolve: (to: string | { path: string; query: Record<string, unknown> }) => { fullPath: string; query: Record<string, unknown> }; replace: (to: { path: string; query: Record<string, unknown> }) => unknown };
}

/**
 * The offers a page load can make once the schema is known (import notes from a previous version of this schema, or
 * resume the last view), and recording the current view as the last one.
 */
export function useStartupOffers(fingerprint: Ref<string | null>, personal: ReturnType<typeof usePersonalState>, nav?: StartupNav) {
  const { route, router } = nav ?? { route: useRoute(), router: useRouter() } as unknown as StartupNav;
  const importFrom = ref<string | null>(null);
  const resumeUrl = ref<string | null>(null);
  // The view as a root-route URL, whichever alias (`/` or `/index.html`) the page was loaded under.
  const viewUrl = computed(() => router.resolve({ path: '/', query: route.query }).fullPath);
  const startupDone = ref(false);
  // The query the page was opened with: a deep link (any view state in it) gets no resume offer.
  const openedWith = { ...route.query } as Record<string, unknown>;
  // Once the schema (and so its stored state) is known: offer to import from another schema version when this one is new,
  // else offer to resume the last view. Runs once per page load, before the current URL is recorded as the last one.
  watch(fingerprint, (fp) => {
    if (!fp || startupDone.value) return;
    if (personal.fresh.value) importFrom.value = personal.previousKeys()[0] ?? null;
    else if (shouldOfferResume(openedWith, personal.lastUrl.value, viewUrl.value)) resumeUrl.value = personal.lastUrl.value;
    startupDone.value = true;
  }, { immediate: true });
  // Record the view being left off at once the startup offers have been decided. An offer on screen keeps its own copy of
  // what it offers, so recording goes on while it shows: an ignored resume offer must not leave the old view as the last.
  watch([viewUrl, startupDone], ([url, done]) => { if (done) personal.setLastUrl(url); }, { immediate: true });
  // Navigating anywhere answers the resume question: the reader has moved on from the view the page opened on.
  watch(viewUrl, () => { if (startupDone.value) resumeUrl.value = null; });
  /** Withdraws an offer the reader dismissed. */
  function dismiss(id: string) { if (id === 'import') importFrom.value = null; else if (id === 'resume') resumeUrl.value = null; }
  const notices = computed<NoticeItem[]>(() => {
    const out: NoticeItem[] = [];
    if (importFrom.value) { const fp = importFrom.value; out.push({ id: 'import', text: 'Import notes, hidden tables and dismissed findings from the most recent previous version of this schema?', action: { label: 'Import', run: () => { personal.importFrom(fp); importFrom.value = null; } } }); }
    if (resumeUrl.value) { const u = resumeUrl.value; out.push({ id: 'resume', text: 'Resume where you left off?', action: { label: 'Resume', run: () => { resumeUrl.value = null; void router.replace({ path: route.path, query: router.resolve(u).query }); } } }); }
    return out;
  });
  return { notices, dismiss };
}
