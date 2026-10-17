import { computed, type Ref } from 'vue';
import type { ViewState } from '~/utils/viewState';

/** The status strip's chips for view settings that differ from the defaults, and what removing each one does. */
export function useChips(opts: {
  state: Ref<ViewState>;
  update: (patch: Partial<ViewState>) => void;
  /** Hidden tables that exist in this schema version. */
  hiddenKnown: Ref<Set<string>>;
  showHidden: Ref<boolean>;
  clearHidden: () => void;
  setShowHidden: (v: boolean) => void;
}) {
  const { state, update, hiddenKnown, showHidden } = opts;
  const chips = computed(() => {
    const out: Array<{ key: string; label: string }> = [];
    if (!state.value.audit) out.push({ key: 'audit', label: 'audit edges hidden' });
    if (state.value.junction) out.push({ key: 'junction', label: 'junctions collapsed' });
    if (state.value.views) out.push({ key: 'views', label: 'views shown' });
    const n = hiddenKnown.value.size, tables = n === 1 ? 'table' : 'tables';
    if (n && showHidden.value) out.push({ key: 'show-hidden', label: `${n} hidden ${tables} shown` });
    else if (n) out.push({ key: 'hidden', label: `${n} ${tables} hidden` });
    return out;
  });
  function removeChip(key: string) {
    if (key === 'audit') update({ audit: true });
    else if (key === 'junction') update({ junction: false });
    else if (key === 'views') update({ views: false });
    else if (key === 'hidden') opts.clearHidden();
    else if (key === 'show-hidden') opts.setShowHidden(false);
  }
  return { chips, removeChip };
}
