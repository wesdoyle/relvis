import { expect, type Page } from '@playwright/test';

export type Site = 'pagila' | 'synthetic';

/** Opens a fixture site (hosted under /<site>/) with an optional query, and waits for the map or focus scene. */
export async function open(page: Page, site: Site, query = ''): Promise<void> {
  await page.goto(`/${site}/${query}`);
  await settled(page);
}

/** Waits until a map or a laid-out (not busy) focus scene is on screen. */
export async function settled(page: Page): Promise<void> {
  await page.locator('.map, .focus-scene:not([data-busy])').first().waitFor({ timeout: 30_000 });
}

/** A table on the canvas: a map tile or a focus-view table box. */
export const table = (page: Page, id: string) => page.locator(`.stage [data-table="${id}"]`);

/** The command palette's search box. */
export const paletteInput = (page: Page) => page.getByRole('combobox', { name: 'Search tables, columns and types' });

/** Opens the palette with the platform shortcut, types a query and waits for the first result. */
export async function search(page: Page, q: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  await expect(paletteInput(page)).toBeFocused();
  await paletteInput(page).fill(q);
  await expect(page.getByRole('option').first()).toBeVisible();
}

/** The current URL's query parameters. */
export function query(page: Page): URLSearchParams {
  return new URL(page.url()).searchParams;
}

/** The last focus layout time the app recorded (ms spent in ELK in the worker). */
export async function lastLayoutMs(page: Page): Promise<number | undefined> {
  return page.evaluate(() => (window as { __verdantLastLayoutMs?: number }).__verdantLastLayoutMs);
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ?? 0;
}

/** Selects a focus-view table by clicking its header (a click on a column row selects the column). */
export async function selectTable(page: Page, id: string): Promise<void> {
  await table(page, id).click({ position: { x: 40, y: 12 } });
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${id.replace('.', '\\.')}(&|$)`));
}

/**
 * Fits the whole scene (F): a focus view opens at a readable scale on its focus table, which can leave neighbours out of
 * view. Waits for the canvas transform to settle rather than to change, since F on a view that is already fitted leaves
 * the transform as it is: settled means unchanged for longer than the 250 ms fit animation, counted from the key press.
 */
export async function fitScene(page: Page): Promise<void> {
  await page.keyboard.press('f');
  await page.locator('.stage svg > g').first().evaluate((g) => new Promise<void>((resolve, reject) => {
    const QUIET_MS = 350; const LIMIT_MS = 5_000;
    const start = performance.now();
    let last = g.getAttribute('transform'); let since = start;
    const id = setInterval(() => {
      const now = performance.now(); const t = g.getAttribute('transform');
      if (t !== last) { last = t; since = now; }
      if (now - since >= QUIET_MS) { clearInterval(id); resolve(); }
      else if (now - start > LIMIT_MS) { clearInterval(id); reject(new Error(`fitScene: the transform kept changing for ${LIMIT_MS} ms`)); }
    }, 25);
  }));
}
