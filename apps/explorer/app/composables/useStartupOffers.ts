import { computed, ref, watch, type Ref } from 'vue';
import { shouldOfferResume } from '~/utils/viewState';
import type { NoticeItem } from '~/components/Notices.vue';
import type { usePersonalState } from './usePersonalState';

/**
 * The offers a page load can make once the schema is known (import notes from a previous version of this schema, or
 * resume the last view), and recording the current view as the last one.
 */
export function useStartupOffers(fingerprint: Ref<string | null>, personal: ReturnType<typeof usePersonalState>) {
  const route = useRoute(); const router = useRouter();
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
  // Record the view being left off at, once the startup offers have been decided (resume offer shown or none).
  watch([viewUrl, startupDone, importFrom, resumeUrl], ([url, done, imp, res]) => { if (done && !imp && !res) personal.setLastUrl(url); }, { immediate: true });
  /** Withdraws an offer the reader dismissed. */
  function dismiss(id: string) { if (id === 'import') importFrom.value = null; else if (id === 'resume') resumeUrl.value = null; }
  const notices = computed<NoticeItem[]>(() => {
    const out: NoticeItem[] = [];
    if (importFrom.value) { const fp = importFrom.value; out.push({ id: 'import', text: 'Import notes and hidden tables from the most recent previous version of this schema?', action: { label: 'Import', run: () => { personal.importFrom(fp); importFrom.value = null; } } }); }
    if (resumeUrl.value) { const u = resumeUrl.value; out.push({ id: 'resume', text: 'Resume where you left off?', action: { label: 'Resume', run: () => { resumeUrl.value = null; void router.replace({ path: route.path, query: router.resolve(u).query }); } } }); }
    return out;
  });
  return { notices, dismiss };
}
