import { computed, type Ref } from 'vue';
import type { SchemaDocument } from '@flowerd/core/browser';
import type { ViewState } from '~/utils/viewState';
import type { RightTab } from './usePersonalState';

/**
 * The right panel's tabs (Inspector | Findings, with the number of cleanup findings not dismissed) and switching between
 * them. Opening Findings under the Structure lens switches to the Cleanup lens so the canvas shades what the list names;
 * choosing a lens never changes the tab.
 */
export function useFindingsTab(opts: {
  doc: Ref<SchemaDocument | null>;
  state: Ref<ViewState>;
  update: (patch: Partial<ViewState>) => void;
  dismissed: Ref<Set<string>>;
  rightTab: Ref<RightTab>;
  setRightTab: (tab: RightTab) => void;
}) {
  const count = computed(() => opts.doc.value?.analysis.findings.filter((f) => f.category === 'cleanup' && !opts.dismissed.value.has(f.id)).length ?? 0);
  const tabs = computed(() => [{ id: 'inspector', label: 'Inspector' }, { id: 'findings', label: 'Findings', count: count.value }]);
  function selectTab(id: string) {
    const tab: RightTab = id === 'findings' ? 'findings' : 'inspector';
    if (tab === 'findings' && opts.state.value.lens === 'structure') opts.update({ lens: 'cleanup' });
    opts.setRightTab(tab);
  }
  return { tabs, count, selectTab };
}
