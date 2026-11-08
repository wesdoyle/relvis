/**
 * A link to the explorer view that shows the same thing as an answer. The keys are the explorer's URL view state
 * (`view`, `t`, `d`, `path`, `q`, `c`, `lens`); apps/explorer/test/contextLinks.test.ts parses every link produced here.
 * Relative (`?view=…`) unless a site URL is given, then absolute to that site's index.html.
 */
export function explorerLink(params: Record<string, string>, siteUrl?: string | null): string {
  const q = new URLSearchParams(params).toString();
  const base = siteUrl ? `${siteUrl.endsWith('/') ? siteUrl : siteUrl + '/'}index.html` : '';
  return `${base}?${q}`;
}
