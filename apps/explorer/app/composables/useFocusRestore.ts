import { nextTick, watch, type Ref } from 'vue';
import type { SchemaDocument } from '@flowerd/core/browser';
import { resolveSelection } from '~/utils/selection';
import type { ViewState } from '~/utils/viewState';
import type { NavigableView } from '~/utils/spatialNav';
import { ANIMATION_MS } from './useCanvas';

/**
 * After a view switch (Enter or double-click into focus, Esc or M back to the map) the element that had focus is gone:
 * focus the selected table once it is drawn, and the stage until then. Focus that has moved elsewhere (rail, inspector,
 * a tile the reader picked) is left alone. The restore ends when the table is focused, when the laid-out scene does not
 * contain it, or shortly after the scene appears if it is still not rendered (off screen), so no later scene or
 * transform change can take focus.
 */
export function useFocusRestore(opts: {
  doc: Ref<SchemaDocument | null>;
  state: Ref<ViewState>;
  stageEl: Ref<HTMLElement | null>;
  activeView: Ref<NavigableView | null>;
  /** The element of a navigable item on the stage (table box, tile or cluster header). */
  navEl: (id: string) => SVGElement | null;
}) {
  const { doc, state, stageEl, activeView, navEl } = opts;
  let restorePending = false;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  function endRestore() { restorePending = false; if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; } }
  function restoreFocus() {
    if (!restorePending) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== stageEl.value) { endRestore(); return; }
    const d = doc.value; const s = d ? resolveSelection(d, state.value.sel) : null;
    const id = s?.kind === 'table' || s?.kind === 'column' ? s.table.id : null;
    const el = id ? navEl(id) : null;
    if (el) { el.focus(); endRestore(); return; }
    if (a !== stageEl.value) stageEl.value?.focus();
    if (!id) { endRestore(); return; } // nothing to wait for
    const scene = activeView.value?.navScene;
    if (!scene) return; // still laying out
    if (!scene.nodes.some((n) => n.id === id)) { endRestore(); return; } // not part of this view
    // In the scene but not rendered yet: allow the framing or restored transform to bring it into view, then stop.
    settleTimer ??= setTimeout(endRestore, ANIMATION_MS * 2);
  }
  // Only switches made while the explorer is open: the view a page load starts in (the URL is parsed once the schema has
  // loaded) takes no focus, so a deep link does not open with the stage focused and its focus ring drawn.
  watch([() => state.value.view, doc], ([view, d], [prevView, before]) => {
    if (!d || !before || view === prevView) return;
    endRestore(); restorePending = true; void nextTick(restoreFocus);
  });
  // The node appears when the scene is laid out or, on the map, once the restored or framing transform brings its cluster
  // into view (off-screen clusters are not rendered).
  watch([() => activeView.value?.navScene, () => activeView.value?.visibleRect], () => { if (restorePending) void nextTick(restoreFocus); });
}
