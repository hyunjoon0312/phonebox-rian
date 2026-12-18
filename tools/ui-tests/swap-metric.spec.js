const { test, expect } = require('@playwright/test');

// The Swap metric (Linux and macOS agents report swapUsedGb / swapTotalGb): a metric tile, a gauge and a chart series
// read it like RAM. The demo reports 8 GB of swap.
async function show(page, widget) {
  await page.goto('/panel/style.css');
  await page.evaluate((widget) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [],
      pages: [{ id: 'metrics', title: 'Metrics', widgets: [{ id: 'w', x: 0, y: 0, w: 6, h: 4, ...widget }] }] }));
  }, widget);
  await page.goto('/panel/');
}

test('the metric tile shows swap in use, as a percentage and as used of total', async ({ page }) => {
  await show(page, { type: 'stat', options: { metric: 'swap' } });
  await expect(page.locator('.t-label')).toHaveText('SWAP');
  await expect(page.locator('.t-val')).toHaveText(/^\d+%$/);
  await expect(page.getByText(/\/ 8(\.0)? GB/)).toBeVisible();
});

test('the gauge names the metric', async ({ page }) => {
  await show(page, { type: 'gauge', options: { metric: 'swap' } });
  await expect(page.locator('.g-label')).toHaveText('SWAP');
});

test('the chart offers swap as a series', async ({ page }) => {
  await page.goto('/panel/');
  const series = await page.evaluate(async () => {
    const { METRICS, hist } = await import('/panel/main.js');
    return { name: METRICS.swap?.name, label: METRICS.swap?.label, history: Array.isArray(hist.swap) };
  });
  expect(series).toEqual({ name: 'Swap', label: 'SWAP', history: true });
});

test('a small swap keeps its hundredths, and a missing one adds no chart samples', async ({ page }) => {
  await page.goto('/panel/');
  await expect(page.locator('.w').first()).toBeVisible();
  const result = await page.evaluate(async () => {
    const m = await import('/panel/main.js');
    const small = { pc: { swapUsedGb: 0.01, swapTotalGb: 0.03 } };
    const labels = { fmt: m.METRICS.swap.fmt(m.METRICS.swap.val(small)), sub: m.METRICS.swap.sub(small) };
    let ts = 9000000000000;
    const state = (pc) => ({ ts: ts++, host: 'test', evSeq: 0, pc: { ramUsedGb: 1, ramTotalGb: 2, ...pc } });
    m.applyState(state({ swapUsedGb: 0.5, swapTotalGb: 1 }));
    const measured = m.hist.swap.length;
    m.applyState(state({ swapUsedGb: null, swapTotalGb: null })); // Windows, or no swap: not a measured 0
    m.applyState(state({}));
    return { ...labels, measured, missing: m.hist.swap.length };
  });
  expect(result).toEqual({ fmt: '0.01', sub: '0.01 / 0.03 GB', measured: result.measured, missing: 0 });
  expect(result.measured).toBeGreaterThan(0);
});

test('disk usage can be selected in Korean settings and saved as a metric', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/panel/style.css');
  await page.evaluate(() => localStorage.setItem('pb-demo-config', JSON.stringify({
    display: { language: 'ko' }, shortcuts: [], pages: [{ id: 'layout', title: 'Layout', widgets: [
      { id: 'tile', type: 'stat', x: 0, y: 0, w: 2, h: 1, options: { metric: 'ram' } }
    ] }]
  })));
  await page.goto('/settings/#pages');
  await page.locator('#canvas .wb').click();
  const metric = page.locator('#inspector select:has(option[value="disk"])');
  await expect(page.locator('#inspector')).toContainText('측정 항목');
  await metric.selectOption({ label: '디스크 사용량' });
  await expect(page.locator('#canvas .wb')).toContainText('디스크 사용량');
  await page.locator('#save').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pb-demo-config')).pages[0].widgets[0].options.metric)).toBe('disk');
});

for (const [width, height] of [[640, 320], [760, 360], [1194, 834]]) {
  test('RAM, swap and disk fit one row at 200% on ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.setItem('pb-demo-config', JSON.stringify({
      display: { language: 'ko', appearance: { fontScale: 200 } }, night: { enabled: false }, shortcuts: [],
      pages: [{ id: 'stats', title: 'Stats', widgets: ['ram', 'swap', 'disk'].map((metric, i) =>
        ({ id: metric, type: 'stat', x: i * 2, y: 0, w: 2, h: 1, options: { metric } })) }]
    })));
    await page.goto('/panel/');
    const tiles = page.locator('.w-stat');
    await expect(tiles.locator('.t-label')).toHaveText(['RAM', '스왑', '디스크']);
    await expect(tiles.locator('.t-val')).toHaveText([/^\d+%$/, /^\d+%$/, '61%']);
    await expect(tiles.locator('.t-sub')).toHaveText([/\/ 64 GB$/, /\/ 8 GB$/, '612 / 1000 GB']);
    const fit = await tiles.evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return Array.from(node.querySelectorAll('.t-val, .t-label, .t-sub')).every(line => {
        const b = line.getBoundingClientRect();
        return b.height > 0 && b.bottom <= r.bottom && b.right <= r.right && line.scrollWidth <= line.clientWidth + 1;
      });
    }));
    expect(fit).toEqual([true, true, true]);
  });
}

test('disk follows the startup volume, keeps zero and clears the trend without a sample', async ({ page }) => {
  await show(page, { type: 'stat', options: { metric: 'disk', trend: false } });
  await expect(page.locator('.t-val')).toHaveText('61%');
  await expect(page.locator('.w-stat canvas')).toBeHidden();
  const result = await page.evaluate(async () => {
    const m = await import('/panel/main.js');
    const root = { name: '/', usedGb: 0, totalGb: 512 };
    const extra = { name: 'Archive', usedGb: 990, totalGb: 1000 };
    const read = (disks, i) => {
      const s = { ts: 9000000000000 + i, host: 'test', evSeq: 0, pc: { disks, seq: 6000 + i } };
      m.applyState(s);
      return [m.METRICS.disk.val(s), m.METRICS.disk.sub(s), m.hist.disk.slice()];
    };
    return [[extra, root], [{ ...root, usedGb: 384 }, extra], [extra], [{ ...root, totalGb: 0 }],
      [{ ...root, usedGb: null }], []].map(read);
  });
  expect(result).toEqual([[0, '0 / 512 GB', [0]], [75, '384 / 512 GB', [0, 75]],
    [null, '', []], [null, '', []], [null, '', []], [null, '', []]]);
});

test('disk uses the same volume on the gauge and chart', async ({ page }) => {
  await show(page, { type: 'gauge', options: { metric: 'disk' } });
  await expect(page.locator('.g-val')).toHaveText('61%');
  await expect(page.locator('.g-sub')).toHaveText('612 / 1000 GB');
  await show(page, { type: 'chart', options: { metrics: ['disk'] } });
  await expect(page.locator('.w-chart .s-main')).toContainText('612 / 1000 GB');
});
