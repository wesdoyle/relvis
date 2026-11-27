import { test, expect, type Page } from '@playwright/test';
import { open, lastLayoutMs, median, percentile } from './helpers';

// Performance budgets on the synthetic 500-table fixture. Every measurement is logged and attached to the report, so a
// pass still shows how close it came. The budgets describe a developer machine; CI runners are slower (1.2 to 1.8 s first
// paint on a two-core GitHub runner) and vary between runs, so VERDANT_PERF_SCALE multiplies the budgets there and the
// suite still trips on regressions of the same order. The browser reports every main-thread task over 50 ms as a long
// task; under a scale only tasks over 50 ms times the scale count, so a 52 ms task on a slow runner is not a failure.
const scale = Number(process.env['VERDANT_PERF_SCALE'] ?? '1');
const LONG_TASK_MS = 50 * scale;
const BUDGET = { firstPaintMs: 1000 * scale, depth2LayoutMs: 300 * scale, longTasks: 0 };
const countLong = (durations: number[]) => durations.filter((d) => d >= LONG_TASK_MS).length;
if (scale !== 1) test.beforeAll(() => { console.log(`[perf] budgets scaled by ${scale}: first paint ${BUDGET.firstPaintMs} ms, depth-2 layout ${BUDGET.depth2LayoutMs} ms, long task from ${LONG_TASK_MS} ms`); });

function record(name: string, value: unknown) {
  const text = JSON.stringify(value);
  console.log(`[perf] ${name}: ${text}`);
  test.info().annotations.push({ type: 'perf', description: `${name}: ${text}` });
}

/**
 * Map first paint: from navigation start (performance.now() is relative to the document's time origin) to the frame
 * after the first [data-cluster] element is inserted, i.e. a requestAnimationFrame inside a requestAnimationFrame, so the
 * frame that contains it has been produced.
 */
async function firstClusterPaint(page: Page, opts: { reload?: boolean; query?: string } = {}): Promise<number> {
  if (!opts.reload) await page.addInitScript(() => {
    const w = window as { __firstClusterPaint?: number };
    const mo = new MutationObserver(() => {
      if (!document.querySelector('[data-cluster]')) return;
      mo.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => { w.__firstClusterPaint = performance.now(); }));
    });
    mo.observe(document, { childList: true, subtree: true });
  });
  if (opts.reload) await page.reload(); else await page.goto(`/synthetic/${opts.query ?? ''}`);
  return page.waitForFunction(() => (window as { __firstClusterPaint?: number }).__firstClusterPaint).then((h) => h.jsonValue() as Promise<number>);
}

test('map first paint under 1 s on 500 tables (median of 5 cold loads)', async ({ browser }) => {
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext();
    runs.push(Math.round(await firstClusterPaint(await context.newPage())));
    await context.close();
  }
  record('map first paint ms (runs)', runs);
  record('map first paint ms (median)', median(runs));
  expect(median(runs)).toBeLessThan(BUDGET.firstPaintMs);
});

test('map first paint under 1 s with the cleanup lens on (median of 5 cold loads)', async ({ browser }) => {
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext();
    runs.push(Math.round(await firstClusterPaint(await context.newPage(), { query: '?lens=cleanup' })));
    await context.close();
  }
  record('map first paint ms, cleanup lens (runs)', runs);
  record('map first paint ms, cleanup lens (median)', median(runs));
  expect(median(runs)).toBeLessThan(BUDGET.firstPaintMs);
});

test('map first paint on reload (warm: the map scene is kept in sessionStorage), median of 5', async ({ browser }) => {
  const context = await browser.newContext(); const page = await context.newPage();
  const cold = Math.round(await firstClusterPaint(page));
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) runs.push(Math.round(await firstClusterPaint(page, { reload: true })));
  const layoutMs = await page.evaluate(() => (window as { __verdantMapLayoutMs?: number }).__verdantMapLayoutMs);
  await context.close();
  record('map first paint ms, first load in the tab', cold);
  record('map first paint ms, warm reloads (runs)', runs);
  record('map first paint ms, warm reloads (median)', median(runs));
  expect(layoutMs, 'a reload skips the ELK passes').toBe(0);
  expect(median(runs)).toBeLessThan(BUDGET.firstPaintMs);
});

// Most synthetic tables reach the 40-table neighbour cap at depth 2; these include the ones with the most edges
// (customer_attachment_29: 40 tables, 91 relationships) and the largest hub.
const FOCI = ['analytics.customer_attachment_29', 'analytics.campaign_note_37', 'billing.invoice', 'core.tenants'];
for (const t of FOCI) {
  test(`depth-2 focus layout under 300 ms: ${t} (cold page)`, async ({ page }) => {
    await open(page, 'synthetic', `?view=focus&t=${t}&d=2`);
    const ms = await lastLayoutMs(page);
    // The minimap draws every node of the laid-out scene (the canvas only renders what is in view).
    const nodes = await page.locator('[data-minimap] .node').count();
    // For context (not a budget): navigation start to the laid-out scene, ELK worker start-up and rendering included.
    const sinceNavigation = Math.round(await page.evaluate(() => performance.now()));
    record(`depth-2 layout ms ${t}`, { ms: ms === undefined ? null : Math.round(ms * 10) / 10, sceneTables: nodes, sinceNavigationMs: sinceNavigation });
    expect(ms, 'a layout ran (not the grid fallback)').toBeGreaterThan(0);
    await expect(page.getByText('Layout worker unavailable')).toHaveCount(0);
    expect(ms!).toBeLessThan(BUDGET.depth2LayoutMs);
  });
}

test('depth 1 → 2 with + on a warm page: layout and time to the laid-out scene', async ({ page }) => {
  await open(page, 'synthetic', '?view=focus&t=analytics.customer_attachment_29');
  const d1Nodes = await page.locator('[data-minimap] .node').count();
  await page.evaluate((before) => {
    const w = window as { __depth?: { t0: number; t1?: number } };
    window.addEventListener('keydown', (e) => { if (e.key === '+') w.__depth = { t0: performance.now() }; }, { capture: true });
    // Stamp the frame after the depth-2 scene is drawn: not busy, and the minimap shows the larger scene.
    new MutationObserver(() => {
      const d = w.__depth; if (!d || d.t1 !== undefined) return;
      if (document.querySelector('.focus-scene[data-busy]') || document.querySelectorAll('[data-minimap] .node').length <= before) return;
      requestAnimationFrame(() => { d.t1 ??= performance.now(); });
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  }, d1Nodes);
  await page.keyboard.press('+');
  await expect(page).toHaveURL(/[?&]d=2(&|$)/);
  const t = await page.waitForFunction(() => { const d = (window as { __depth?: { t0: number; t1?: number } }).__depth; return d?.t1 !== undefined ? d.t1 - d.t0 : null; }).then((h) => h.jsonValue() as Promise<number>);
  const ms = await lastLayoutMs(page);
  record('warm depth 1→2 analytics.customer_attachment_29', { layoutMs: Math.round(ms! * 10) / 10, keyToSceneMs: Math.round(t), d1Tables: d1Nodes, d2Tables: await page.locator('[data-minimap] .node').count() });
  expect(ms!).toBeLessThan(BUDGET.depth2LayoutMs);
});

/**
 * Drags the canvas 40 steps while counting long tasks (main-thread tasks over 50 ms, which drop frames at 60 fps) and
 * recording requestAnimationFrame intervals.
 */
async function measureDrag(page: Page): Promise<{ longTasks: number; longest: number; frames: number; p95: number; max: number }> {
  await page.evaluate(() => {
    const w = window as unknown as { __perf: { long: number[]; frames: number[]; stop: boolean } };
    w.__perf = { long: [], frames: [], stop: false };
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__perf.long.push(e.duration); }).observe({ type: 'longtask' });
    let last = 0;
    const tick = (t: number) => { if (last) w.__perf.frames.push(t - last); last = t; if (!w.__perf.stop) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const box = (await page.locator('.stage .canvas').boundingBox())!;
  const x0 = box.x + box.width / 2, y0 = box.y + box.height / 2;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 40; i++) {
    await page.mouse.move(x0 + i * 8, y0 + i * 4);
    // One step per frame, as a real drag delivers pointer moves.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  }
  await page.mouse.up();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
  const { long, frames } = await page.evaluate(() => {
    const w = window as unknown as { __perf: { long: number[]; frames: number[]; stop: boolean } };
    w.__perf.stop = true; return w.__perf;
  });
  return { longTasks: countLong(long), longest: Math.round(Math.max(0, ...long)), frames: frames.length, p95: Math.round(percentile(frames, 95) * 10) / 10, max: Math.round(Math.max(...frames) * 10) / 10 };
}

async function expectPanned(page: Page, before: string | null) {
  const after = await page.locator('.stage .canvas-svg > g').getAttribute('transform');
  expect(after, 'the drag moved the canvas').not.toBe(before);
}

test('panning the 500-table map at fit has no long tasks', async ({ page }) => {
  await open(page, 'synthetic');
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  const before = await page.locator('.stage .canvas-svg > g').getAttribute('transform');
  const r = await measureDrag(page);
  record('pan map at fit', r);
  await expectPanned(page, before);
  expect(r.longTasks).toBe(BUDGET.longTasks);
});

// The cleanup lens is styling over the same scene; its per-tile data is computed once, so a pan frame costs the same.
test('panning the 500-table map under the cleanup lens has no long tasks', async ({ page }) => {
  await open(page, 'synthetic', '?lens=cleanup');
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  await expect(page.locator('g.tile.ghost').first()).toBeAttached();
  const before = await page.locator('.stage .canvas-svg > g').getAttribute('transform');
  const r = await measureDrag(page);
  record('pan map at fit, cleanup lens', r);
  await expectPanned(page, before);
  expect(r.longTasks).toBe(BUDGET.longTasks);
});

test('panning a depth-2 focus view has no long tasks', async ({ page }) => {
  await open(page, 'synthetic', '?view=focus&t=core.tenants&d=2');
  const before = await page.locator('.stage .canvas-svg > g').getAttribute('transform');
  const r = await measureDrag(page);
  record('pan focus core.tenants d=2', r);
  await expectPanned(page, before);
  expect(r.longTasks).toBe(BUDGET.longTasks);
});

test('switching lens on the 500-table map causes no long tasks', async ({ page }) => {
  await open(page, 'synthetic');
  await expect(page.locator('[data-cluster]')).toHaveCount(56);
  await page.evaluate(() => {
    const w = window as unknown as { __lensLong: number[] };
    w.__lensLong = [];
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__lensLong.push(e.duration); }).observe({ type: 'longtask' });
  });
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
  const switches: number[] = [];
  for (const lens of ['cleanup', 'structure', 'cleanup', 'structure'] as const) {
    const t0 = await page.evaluate(() => performance.now());
    await page.locator(`[data-lens="${lens}"]`).click();
    if (lens === 'cleanup') await expect(page.locator('g.tile.ghost').first()).toBeAttached(); else await expect(page.locator('g.tile.ghost')).toHaveCount(0);
    await frame();
    switches.push(Math.round((await page.evaluate(() => performance.now())) - t0));
  }
  const long = await page.evaluate(() => (window as unknown as { __lensLong: number[] }).__lensLong);
  record('lens switches (ms each, includes the click round trip)', switches);
  record('lens switch long tasks', long);
  expect(countLong(long)).toBe(BUDGET.longTasks);
});
