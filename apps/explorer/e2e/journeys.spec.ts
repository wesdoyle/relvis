import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { open, settled, table, paletteInput, search, query, selectTable, fitScene } from './helpers';

const FILM = 'public.film';
const pathPanel = (page: Page) => page.getByRole('region', { name: 'Path' });

test('map first, then palette, focus, depth, find path, reload, back to the map, dark mode', async ({ page }) => {
  await open(page, 'pagila');
  // Map first: pagila's public schema is one cluster, and partitions fold into their root.
  await expect(page.locator('[data-cluster]')).toHaveCount(1);
  await expect(table(page, 'public.payment')).toHaveCount(1);
  await expect(table(page, 'public.payment_p2022_01')).toHaveCount(0);
  expect(query(page).get('view')).toBeNull();

  // Palette → focus.
  await search(page, 'film');
  await expect(page.getByRole('option').first()).toContainText(FILM);
  await page.keyboard.press('Enter');
  await expect(paletteInput(page)).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]view=focus&t=public\.film(&|$)/);
  await settled(page);
  await expect(table(page, FILM)).toBeVisible();
  await expect(table(page, 'public.inventory')).toBeVisible();
  await expect(table(page, 'public.rental')).toHaveCount(0);

  // Depth 2 brings in the tables two hops away.
  await page.keyboard.press('+');
  await expect(page).toHaveURL(/[?&]d=2(&|$)/);
  await settled(page);
  await fitScene(page);
  await expect(table(page, 'public.rental')).toBeVisible();
  // F on a view that is already fitted leaves the transform as it is; the helper must still return.
  const fitted = await page.locator('.stage svg > g').first().getAttribute('transform');
  await fitScene(page);
  expect(await page.locator('.stage svg > g').first().getAttribute('transform')).toBe(fitted);

  // Find path: inspector button, then pick the destination in the palette.
  await selectTable(page, FILM);
  await page.getByRole('button', { name: 'Find path from here…' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Finding a path from' })).toBeVisible();
  await search(page, 'customer');
  await expect(page.getByRole('option').first()).toContainText('public.customer');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]path=public\.film(%2C|,)public\.customer(&|$)/);
  const routes = pathPanel(page).getByRole('button', { name: /^Path \d+, \d+ hops?$/ });
  await expect(routes.first()).toBeVisible();
  const routeCount = await routes.count();
  expect(routeCount).toBeGreaterThan(0);

  // Reload restores the same view: URL, depth, path panel and highlighted path edges.
  const url = page.url();
  await page.reload();
  await settled(page);
  expect(page.url()).toBe(url);
  await fitScene(page);
  await expect(table(page, 'public.rental')).toBeVisible();
  await expect(routes).toHaveCount(routeCount);

  // Browser back walks the history to the map.
  for (let i = 0; i < 8 && query(page).get('view') === 'focus'; i++) await page.goBack();
  await expect(page.locator('.map')).toBeVisible();
  expect(query(page).get('view')).toBeNull();

  // Dark mode, remembered across a reload.
  await page.getByRole('button', { name: /^Theme: system\. Switch to dark/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await settled(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('a hidden table stays hidden across a reload', async ({ page }) => {
  await open(page, 'pagila', `?view=focus&t=${FILM}`);
  await expect(table(page, 'public.language')).toBeVisible();
  await selectTable(page, 'public.language');
  await page.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(table(page, 'public.language')).toHaveCount(0);
  await expect(page.locator('.status')).toContainText('1 table hidden');
  // Personal state is saved (debounced) under the schema fingerprint.
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => /^verdant:[0-9a-f]{64}$/.test(k) && localStorage.getItem(k)!.includes('public.language')).length)).toBe(1);
  await page.reload();
  await settled(page);
  await expect(table(page, FILM)).toBeVisible();
  await expect(table(page, 'public.language')).toHaveCount(0);
  await expect(page.locator('.status')).toContainText('1 table hidden');
  // Removing the chip shows it again.
  await page.getByRole('button', { name: 'remove 1 table hidden' }).click();
  await settled(page);
  await expect(table(page, 'public.language')).toBeVisible();
});

test('an unknown table in the URL falls back to the map with a dismissible notice', async ({ page }) => {
  await open(page, 'pagila', '?view=focus&t=public.nope');
  await expect(page.locator('.map')).toBeVisible();
  const notice = page.locator('[data-notice]').filter({ hasText: 'public.nope' });
  await expect(notice).toContainText('is not in this schema; showing the map');
  await notice.getByRole('button', { name: /^Dismiss/ }).click();
  await expect(notice).toHaveCount(0);
});

test('synthetic map draws every cluster; a hub focus shows hub badges', async ({ page }) => {
  await open(page, 'synthetic');
  // Clusters off screen are not rendered: fit-to-screen shows the whole map, so all 56 are drawn.
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  await open(page, 'synthetic', '?view=focus&t=core.tenants&d=2');
  await expect(table(page, 'core.tenants')).toBeVisible();
  // The focus hub carries its truncation label; other hubs in view carry a badge of their undrawn references.
  await expect(table(page, 'core.tenants').locator('[data-truncated]')).toContainText(/^\+\d+ more$/);
  // A hub's neighbours do not fit at 60%, so the view opens on the hub alone; fit it so every badge is on the canvas.
  await fitScene(page);
  const badge = page.locator('.stage [data-table] [data-hub]').first();
  await expect(badge).toBeVisible();
  const hub = await badge.locator('xpath=ancestor::*[@data-table][1]').getAttribute('data-table');
  const hubs = await page.evaluate(() => fetch('./schema.json').then((r) => r.json()).then((d: { analysis: { hubs: { table: string }[] } }) => d.analysis.hubs.map((h) => h.table)));
  expect(hubs).toContain(hub);
  expect(hub).not.toBe('core.tenants');
  // Clicking the badge focuses that hub.
  await badge.click();
  await expect(page).toHaveURL(new RegExp(`[?&]t=${hub!.replace('.', '\\.')}(&|$)`));
});

test('keyboard only: Tab to the map, arrows, Enter into focus, Esc back', async ({ page }) => {
  await open(page, 'pagila');
  const activeItem = () => page.evaluate(() => {
    const el = document.activeElement; if (!el?.closest('.stage')) return null;
    return el.closest('[data-table]')?.getAttribute('data-table') ?? (el.closest('[data-cluster-header]') ? `cluster:${el.closest('[data-cluster]')!.getAttribute('data-cluster')}` : null);
  });
  let item: string | null = null;
  for (let i = 0; i < 40 && !item; i++) { await page.keyboard.press('Tab'); item = await activeItem(); }
  expect(item, 'Tab reaches the map').toBe('cluster:public');

  await page.keyboard.press('ArrowDown');
  await expect.poll(activeItem).not.toBe('cluster:public');
  const first = (await activeItem())!;
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${first.replace('.', '\\.')}(&|$)`));
  await page.keyboard.press('ArrowRight');
  await expect.poll(activeItem).not.toBe(first);
  const picked = (await activeItem())!;
  expect(picked).toMatch(/^public\./);
  // No wait for the selection's history replace to land: Enter acts on the selection the arrow key just made.

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`[?&]view=focus&t=${picked.replace('.', '\\.')}(&|$)`));
  await settled(page);
  await expect.poll(activeItem, { message: 'focus moves to the focus table' }).toBe(picked);
  await page.keyboard.press('+');
  await expect(page).toHaveURL(/[?&]d=2(&|$)/);

  // Esc steps back through history: depth 2 → depth 1 → the map.
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/[?&]d=2/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.map')).toBeVisible();
  expect(query(page).get('view')).toBeNull();
  await expect.poll(activeItem, { message: 'focus returns to the table on the map' }).toBe(picked);
});

test('the report panel opens from the top bar and closes with Esc', async ({ page }) => {
  await open(page, 'pagila');
  const trigger = page.getByRole('button', { name: /^⚠ 1$/ });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Extraction report' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('dump_no_stats');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.map')).toBeVisible();
  await expect(trigger).toBeFocused();
});

test('the pagila build opens from disk (file://)', async ({ page }) => {
  const index = fileURLToPath(new URL('../e2e-sites/pagila/index.html', import.meta.url));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`file://${index}`);
  await settled(page);
  await expect(page.locator('[data-cluster]')).toHaveCount(1);
  await table(page, FILM).dblclick();
  await expect(page).toHaveURL(/index\.html\?view=focus&t=public\.film/);
  await settled(page);
  // The ELK worker runs from a Blob on file:// too: a real layout, not the grid fallback.
  await expect(page.getByText('Layout worker unavailable')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __verdantLastLayoutMs?: number }).__verdantLastLayoutMs)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('an ignored resume offer does not keep the old view: the view navigated to is the one offered next time', async ({ page }) => {
  await open(page, 'pagila', '?view=focus&t=public.rental');
  await open(page, 'pagila');
  const resume = page.locator('[data-notice="resume"]');
  await expect(resume).toBeVisible();
  // Ignore the offer and go somewhere else.
  await search(page, FILM);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]t=public\.film(&|$)/);
  await settled(page);
  await expect(resume).toHaveCount(0);
  await open(page, 'pagila');
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page).toHaveURL(/[?&]view=focus&t=public\.film(&|$)/);
});

test('a different database on the same origin is not offered an import of the first one\'s notes', async ({ page }) => {
  await open(page, 'pagila', `?view=focus&t=${FILM}`);
  await selectTable(page, 'public.language');
  await page.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => /^verdant:[0-9a-f]{64}$/.test(k)).length)).toBe(1);
  await open(page, 'synthetic');
  // The synthetic build's state is saved (its last view), so the offer would have been decided by now.
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => /^verdant:[0-9a-f]{64}$/.test(k)).length)).toBe(2);
  await expect(page.locator('[data-notice="import"]')).toHaveCount(0);
});

test('back after a palette pick returns to the view before the search, without the query or the palette', async ({ page }) => {
  await open(page, 'pagila');
  await search(page, 'film');
  await expect(page).toHaveURL(/[?&]q=film(&|$)/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]view=focus&t=public\.film(&|$)/);
  await settled(page);
  await page.goBack();
  await expect(page.locator('.map')).toBeVisible();
  expect(query(page).get('q')).toBeNull();
  await expect(paletteInput(page)).toHaveCount(0);
  await page.reload();
  await settled(page);
  await expect(paletteInput(page)).toHaveCount(0);
});

test('the 500-table map opens readable at 1440×900: cluster labels are drawn even below the names zoom band', async ({ page }) => {
  await open(page, 'synthetic');
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  await expect(page.locator('[data-overview-label]')).toHaveCount(56);
  await expect(page.locator('[data-overview-label]').first()).toBeVisible();
});

test('picking a table in the rail on the map pans its tile into view without changing the zoom', async ({ page }) => {
  const clusters = await page.goto('/synthetic/schema.json').then((r) => r!.json()) as { analysis: { clusters: Array<{ id: string; tables: string[] }> } };
  const [framed, other] = [clusters.analysis.clusters[0]!, clusters.analysis.clusters.at(-1)!];
  await open(page, 'synthetic', `?c=${encodeURIComponent(framed.id)}`);
  await page.waitForTimeout(400); // framing animates
  const tf = () => page.locator('.stage svg > g').first().getAttribute('transform');
  const scale = async () => Number(/scale\(([\d.e-]+)\)/.exec((await tf())!)![1]);
  const target = other.tables[0]!;
  await expect(table(page, target)).toHaveCount(0); // its cluster is off screen, so not rendered
  const before = await scale();
  await page.locator(`.panel [data-table="${target}"]`).click();
  await expect(page).toHaveURL(new RegExp(`[?&]sel=${target.replace('.', '\\.')}(&|$)`));
  await expect(table(page, target)).toBeInViewport();
  expect(await scale()).toBeCloseTo(before, 6);
});

const lensRadio = (page: Page, lens: 'structure' | 'cleanup') => page.locator(`[data-lens="${lens}"]`);
// The page-level coverage line in the status strip (the Findings panel carries its own copy).
const statusCoverage = (page: Page) => page.locator('.status [data-coverage]');
const tileTransforms = (page: Page) => page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll<SVGElement>('.stage g.tile[data-table]')).map((e) => [e.getAttribute('data-table')!, e.style.transform])));

test('cleanup journey: lens, findings, focus, dismiss, reload, copy, back to structure', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, 'synthetic');
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  await expect(statusCoverage(page)).toHaveCount(0);
  const before = await tileTransforms(page);
  expect(Object.keys(before).length).toBeGreaterThan(0);

  // Tab to the lens group, then ArrowRight selects Cleanup and focus follows.
  for (let i = 0; i < 10; i++) {
    if (await page.evaluate(() => document.activeElement?.hasAttribute('data-lens'))) break;
    await page.keyboard.press('Tab');
  }
  await expect(lensRadio(page, 'structure')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(lensRadio(page, 'cleanup')).toHaveAttribute('aria-checked', 'true');
  await expect(lensRadio(page, 'cleanup')).toBeFocused();
  await expect(page).toHaveURL(/[?&]lens=cleanup(&|$)/);
  await expect(statusCoverage(page)).toContainText('Usage counters cover');
  await expect(page.locator('g.tile.ghost').first()).toBeAttached();

  // Findings tab → first "Unused tables" row → focus view on that table, drawn as a ghost with a subtitle.
  await page.getByRole('tab', { name: /^Findings/ }).click();
  const heading = page.locator('[data-rule-heading="unused-table"]');
  await expect(heading).toContainText('Unused tables');
  const row = page.locator('[data-row]').filter({ has: page.locator('[data-finding^="unused-table"]') }).first();
  const subject = (await row.locator('.subject').textContent())!.trim();
  await row.locator('button.row').click();
  await expect(page).toHaveURL(new RegExp(`[?&]view=focus&t=${subject.replace('.', '\\.')}(&|$)`));
  await settled(page);
  const box = table(page, subject);
  await expect(box).toHaveClass(/ghost/);
  await expect(box.locator('[data-subtitle]')).toBeVisible();

  // Dismissing the finding removes the ghost, and the dismissal survives a reload.
  await row.locator('[data-action="dismiss"]').click();
  await expect(table(page, subject)).not.toHaveClass(/ghost/);
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => /^verdant:[0-9a-f]{64}$/.test(k) && localStorage.getItem(k)!.includes('unused-table')).length)).toBe(1);
  await page.reload();
  await settled(page);
  await expect(table(page, subject)).toBeVisible();
  await expect(table(page, subject)).not.toHaveClass(/ghost/);

  // Copy as Markdown (the findings tab is remembered across the reload).
  await page.getByRole('button', { name: 'Copy as Markdown' }).click();
  await expect(page.locator('[data-copy-status]')).toHaveText('Copied');
  const md = await page.evaluate(() => navigator.clipboard.readText());
  expect(md.startsWith('# Cleanup findings — synthetic')).toBe(true);
  const unused = md.split('\n## ').find((sec) => sec.startsWith('Unused tables'))!;
  expect(unused, 'a dismissed finding is not exported').not.toContain(`| ${subject} |`);

  // Back to Structure: no cleanup styling, no coverage line, and the map is where it was.
  await lensRadio(page, 'structure').click();
  await expect(statusCoverage(page)).toHaveCount(0);
  await expect(page.locator('.stage .ghost')).toHaveCount(0);
  // A fresh load of the plain map URL (history back would restore the earlier Cleanup entries).
  await open(page, 'synthetic');
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  await expect(page.locator('.stage .ghost')).toHaveCount(0);
  expect(await tileTransforms(page)).toEqual(before);
});

test('the lens switcher: arrow keys move the lens both ways, coverage shows only under Cleanup', async ({ page }) => {
  await open(page, 'synthetic');
  await lensRadio(page, 'structure').focus();
  await expect(statusCoverage(page)).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(lensRadio(page, 'cleanup')).toBeFocused();
  await expect(lensRadio(page, 'cleanup')).toHaveAttribute('aria-checked', 'true');
  await expect(statusCoverage(page)).toHaveCount(1);
  await page.keyboard.press('ArrowLeft');
  await expect(lensRadio(page, 'structure')).toBeFocused();
  await expect(lensRadio(page, 'structure')).toHaveAttribute('aria-checked', 'true');
  await expect(statusCoverage(page)).toHaveCount(0);
});

test('the top bar with the lens switcher does not overflow at 390 px wide', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'synthetic');
  await expect(lensRadio(page, 'cleanup')).toBeVisible();
  const m = await page.evaluate(() => {
    const bar = document.querySelector('.topbar') as HTMLElement;
    const lens = document.querySelector('.lens') as HTMLElement;
    return { barScroll: bar.scrollWidth, barClient: bar.clientWidth, lensRight: lens.getBoundingClientRect().right, view: window.innerWidth };
  });
  expect(m.barScroll).toBeLessThanOrEqual(m.barClient);
  expect(m.barClient, 'the bar keeps to the viewport').toBeLessThanOrEqual(m.view);
  expect(m.lensRight).toBeLessThanOrEqual(m.view);
});
