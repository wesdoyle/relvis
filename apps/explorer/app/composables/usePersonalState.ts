import { computed, onScopeDispose, getCurrentScope, ref, watch, type Ref } from 'vue';
import { safeStorage } from '../utils/storage';
import { NOTE_MAX } from '../utils/notes';

export interface PersonalState {
  hidden: string[]; pinned: string[]; notes: Record<string, string>; clusterNames: Record<string, string>; unfolded: string[]; lastUrl: string | null;
  /** Finding ids the reader dismissed; ids embed the rule and subject, so they stay meaningful across schema versions. */
  dismissed: string[];
  /** The right panel's tab. */
  rightTab?: RightTab;
  showHidden?: boolean; railCollapsed?: string[]; leftOpen?: boolean; rightOpen?: boolean; updatedAt?: number;
  /** The catalog's database name, so an import is only offered between versions of the same database. */
  database?: string;
}
export type RightTab = 'inspector' | 'findings';
const EMPTY = (): PersonalState => ({ hidden: [], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null, dismissed: [] });
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const strMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  return out;
};
/** Stored JSON from any version: wrong types fall back to empty rather than breaking the page. */
function parse(raw: string | null): { state: PersonalState; found: boolean } {
  if (!raw) return { state: EMPTY(), found: false };
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (!o || typeof o !== 'object') return { state: EMPTY(), found: false };
    return { found: true, state: {
      hidden: strings(o.hidden), pinned: strings(o.pinned), unfolded: strings(o.unfolded), notes: strMap(o.notes), clusterNames: strMap(o.clusterNames),
      dismissed: strings(o.dismissed), rightTab: o.rightTab === 'findings' ? 'findings' : 'inspector',
      lastUrl: typeof o.lastUrl === 'string' ? o.lastUrl : null, showHidden: o.showHidden === true, railCollapsed: strings(o.railCollapsed),
      leftOpen: o.leftOpen !== false, rightOpen: o.rightOpen !== false, updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0,
      ...(typeof o.database === 'string' ? { database: o.database } : {}),
    } };
  } catch { return { state: EMPTY(), found: false }; }
}

/**
 * Reader state (hidden, pinned, notes, ...) stored under verdant:<fingerprint>; every setter replaces its value and saves after 200 ms.
 * `database` is the catalog's database name, stored with the state: every static build opened from disk (and every local
 * serve) shares one browser origin, so the name is what tells a previous version of this database from an unrelated one.
 */
export function usePersonalState(fingerprint: Ref<string | null>, database: Ref<string | null> = ref(null)) {
  const storage = safeStorage();
  const hidden = ref(new Set<string>()), pinned = ref(new Set<string>()), unfolded = ref(new Set<string>()), railCollapsed = ref(new Set<string>());
  const notes = ref<Record<string, string>>({}), clusterNames = ref<Record<string, string>>({}), lastUrl = ref<string | null>(null);
  const dismissed = ref(new Set<string>());
  const showHidden = ref(false), leftOpen = ref(true), rightOpen = ref(true), rightTab = ref<RightTab>('inspector');
  /** True when nothing is stored for the current fingerprint yet. */
  const fresh = ref(true);
  const key = () => (fingerprint.value ? `verdant:${fingerprint.value}` : null);
  function apply(s: PersonalState) {
    hidden.value = new Set(s.hidden); pinned.value = new Set(s.pinned); unfolded.value = new Set(s.unfolded); dismissed.value = new Set(s.dismissed);
    notes.value = s.notes; clusterNames.value = s.clusterNames;
  }
  function load() {
    const k = key(); const { state: s, found } = parse(k ? storage.get(k) : null);
    apply(s); lastUrl.value = s.lastUrl; showHidden.value = s.showHidden ?? false; railCollapsed.value = new Set(s.railCollapsed);
    leftOpen.value = s.leftOpen ?? true; rightOpen.value = s.rightOpen ?? true; rightTab.value = s.rightTab ?? 'inspector'; fresh.value = !found;
  }
  const saveFailed = ref(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingKey: string | null = null;
  function write(k: string) {
    const s: PersonalState = {
      hidden: [...hidden.value], pinned: [...pinned.value], notes: notes.value, clusterNames: clusterNames.value, unfolded: [...unfolded.value], lastUrl: lastUrl.value,
      dismissed: [...dismissed.value], rightTab: rightTab.value,
      showHidden: showHidden.value, railCollapsed: [...railCollapsed.value], leftOpen: leftOpen.value, rightOpen: rightOpen.value, updatedAt: Date.now(),
      ...(database.value ? { database: database.value } : {}),
    };
    if (storage.set(k, JSON.stringify(s))) { fresh.value = false; saveFailed.value = false; } else if (storage.available) saveFailed.value = true;
  }
  /** Performs a pending write now (page hide, fingerprint change). */
  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    const k = pendingKey; pendingKey = null;
    if (k) write(k);
  }
  // The key is taken when the edit is made, so a write queued under one fingerprint never lands under another.
  function save() {
    const k = key(); if (!k) return;
    if (pendingKey && pendingKey !== k) flush();
    pendingKey = k;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 200);
  }
  watch(fingerprint, (_n, old) => {
    // Flush the old schema's edits to the old key before the new state loads (its state is still in memory here).
    if (old && pendingKey) flush();
    load();
  }, { immediate: true, flush: 'sync' });
  if (typeof window !== 'undefined') {
    const onHide = () => flush();
    const onVis = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', onHide); document.addEventListener('visibilitychange', onVis);
    if (getCurrentScope()) onScopeDispose(() => { window.removeEventListener('pagehide', onHide); document.removeEventListener('visibilitychange', onVis); });
  }
  const toggle = (set: Ref<Set<string>>, id: string) => { const n = new Set(set.value); if (n.has(id)) n.delete(id); else n.add(id); set.value = n; save(); };
  const setMember = (set: Ref<Set<string>>, id: string, on: boolean) => {
    if (set.value.has(id) === on) return;
    const n = new Set(set.value); if (on) n.add(id); else n.delete(id); set.value = n; save();
  };
  return {
    hidden, pinned, unfolded, notes, clusterNames, lastUrl, showHidden, railCollapsed, leftOpen, rightOpen, rightTab, fresh,
    /** Dismissed finding ids, read by the map and focus styling, the inspector's Health section and the Findings panel. */
    dismissedSet: computed(() => dismissed.value),
    dismiss: (id: string) => setMember(dismissed, id, true), restore: (id: string) => setMember(dismissed, id, false),
    setRightTab(tab: RightTab) { if (rightTab.value === tab) return; rightTab.value = tab; save(); }, saveFailed, flush, available: storage.available,
    toggleHidden: (id: string) => toggle(hidden, id), togglePinned: (id: string) => toggle(pinned, id), toggleFold: (id: string) => toggle(unfolded, id),
    toggleRailCluster: (id: string) => toggle(railCollapsed, id),
    clearHidden() { hidden.value = new Set(); save(); },
    setShowHidden(v: boolean) { showHidden.value = v; save(); },
    setPanel(side: 'left' | 'right', open: boolean) { (side === 'left' ? leftOpen : rightOpen).value = open; save(); },
    setNote(id: string, text: string) { const n = { ...notes.value }; if (text.trim()) n[id] = text.slice(0, NOTE_MAX); else delete n[id]; notes.value = n; save(); },
    renameCluster(id: string, name: string) { const n = { ...clusterNames.value }; if (name.trim()) n[id] = name.trim(); else delete n[id]; clusterNames.value = n; save(); },
    setLastUrl(url: string) { if (lastUrl.value === url) return; lastUrl.value = url; save(); },
    /**
     * Other fingerprints with stored state for the same database name, most recently saved first. State saved without a
     * name (older versions) is not offered: it cannot be told apart from another database's.
     */
    previousKeys: () => storage.keys().filter((k) => k.startsWith('verdant:') && k !== key() && k !== 'verdant:theme' && k !== 'verdant:probe')
      .map((k) => ({ fp: k.slice('verdant:'.length), at: parse(storage.get(k)) }))
      .filter((e) => e.at.found && !!database.value && e.at.state.database === database.value).sort((a, b) => (b.at.state.updatedAt ?? 0) - (a.at.state.updatedAt ?? 0)).map((e) => e.fp),
    /** Copies notes, hidden tables, pins, folds, cluster names and dismissed findings (not view settings) from another fingerprint's stored state. */
    importFrom(fp: string) {
      const { state: s, found } = parse(storage.get(`verdant:${fp}`)); if (!found) return;
      apply(s); save();
    },
  };
}
