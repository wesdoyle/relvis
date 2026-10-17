export interface ViewState { view: 'map' | 'focus'; t: string | null; d: 1 | 2 | 3; sel: string | null; c: string | null; path: [string, string] | null; pi: number; audit: boolean; junction: boolean; views: boolean; q: string | null; lens: 'structure' | 'cleanup' }
export const DEFAULT_VIEW: ViewState = { view: 'map', t: null, d: 1, sel: null, c: null, path: null, pi: 0, audit: true, junction: false, views: false, q: null, lens: 'structure' };

const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : Array.isArray(v) && typeof v[0] === 'string' && v[0].length ? v[0] : null);
const bool = (v: unknown, dflt: boolean): boolean => { const s = str(v); return s === null ? dflt : s !== '0'; };

export function parseViewState(query: Record<string, unknown>, known: { tables: Set<string>; clusters: Set<string> }): { state: ViewState; notices: string[] } {
  const notices: string[] = [];
  const s: ViewState = { ...DEFAULT_VIEW };
  const t = str(query['t']);
  if (t && known.tables.has(t)) s.t = t; else if (t) notices.push(`Table "${t}" is not in this schema; showing the map.`);
  s.view = str(query['view']) === 'focus' && s.t ? 'focus' : 'map';
  const d = Number(str(query['d']) ?? 1); s.d = (Number.isFinite(d) ? Math.min(3, Math.max(1, Math.round(d))) : 1) as 1 | 2 | 3;
  s.sel = str(query['sel']);
  const c = str(query['c']); s.c = c && known.clusters.has(c) ? c : null;
  const p = str(query['path'])?.split(',');
  if (p && p.length === 2 && known.tables.has(p[0]!) && known.tables.has(p[1]!)) s.path = [p[0]!, p[1]!]; else if (p) notices.push('Path endpoints are not in this schema.');
  const pi = Number(str(query['pi']) ?? 0); s.pi = Number.isFinite(pi) && pi >= 0 ? Math.floor(pi) : 0;
  s.audit = bool(query['audit'], true); s.junction = bool(query['junction'], false); s.views = str(query['views']) === '1';
  s.q = str(query['q']);
  s.lens = str(query['lens']) === 'cleanup' ? 'cleanup' : 'structure';
  return { state: s, notices };
}

export function serializeViewState(s: ViewState): Record<string, string> {
  const q: Record<string, string> = {};
  if (s.view !== 'map') q['view'] = s.view;
  if (s.t) q['t'] = s.t;
  if (s.d !== 1) q['d'] = String(s.d);
  if (s.sel) q['sel'] = s.sel;
  if (s.c) q['c'] = s.c;
  if (s.path) q['path'] = s.path.join(',');
  if (s.pi) q['pi'] = String(s.pi);
  if (!s.audit) q['audit'] = '0';
  if (s.junction) q['junction'] = '1';
  if (s.views) q['views'] = '1';
  if (s.q) q['q'] = s.q;
  if (s.lens !== 'structure') q['lens'] = s.lens;
  return q;
}

/** Query parameters that carry view state (spec 9.3). */
export const VIEW_KEYS = ['view', 't', 'd', 'sel', 'c', 'path', 'pi', 'audit', 'junction', 'views', 'q', 'lens'] as const;
/**
 * Whether to offer "resume where you left off": only when the page was opened without any view state (a deep link
 * already says where to be), and the last recorded view differs from the current one.
 */
export function shouldOfferResume(query: Record<string, unknown>, lastUrl: string | null, currentUrl: string): boolean {
  if (VIEW_KEYS.some((k) => query[k] !== undefined)) return false;
  return !!lastUrl && lastUrl !== currentUrl;
}
