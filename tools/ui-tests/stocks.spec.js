const { test, expect } = require('@playwright/test');

test('the stock watchlist and charts render and refresh', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.addInitScript(() => {
    const config = JSON.stringify({
      display: { language: 'en' }, night: { enabled: false }, rules: [], shortcuts: [],
      pages: [{ id: 'markets', title: 'Markets', widgets: [
        { id: 'list', type: 'stocks', x: 0, y: 0, w: 4, h: 3 },
        { id: 'charts', type: 'stocks', x: 4, y: 0, w: 4, h: 3, options: { mode: 'chart', colours: 'green-up' } },
      ] }],
    });
    localStorage.setItem('cfg', config);
    localStorage.setItem('pb-demo-config', config);
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/panel/');
  const charts = page.locator('.sc-grid');
  await expect(charts.locator('canvas')).toHaveCount(2);
  await expect(charts.locator('.sc-pct').first()).toHaveText('+0.51%');
  await expect(charts.locator('.sc-pct').first()).toHaveCSS('color', 'rgb(34, 197, 94)');
  await expect(page.locator('.fx-list')).toContainText('Shanghai Composite');
  await expect(page.locator('.fx-list')).toContainText('TENCENT');
  await expect(page.locator('.fx-list')).not.toContainText('腾讯控股');
  await expect(page.locator('.fx-list .fx-v').first()).toHaveText('3,375.21');
  const minutePrices = await page.evaluate(async () => {
    const demo = code => fetch('/api/stocks/minutes?code=' + code).then(r => r.json());
    const [shanghai, tencent] = await Promise.all([demo('sh000001'), demo('hk00700')]);
    return [shanghai.points.at(-1)[1], tencent.points.at(-1)[1]];
  });
  expect(minutePrices).toEqual([3375.21, 410.8]);
  await page.evaluate(() => {
    const fetchDemo = window.fetch;
    window.minuteRequests = 0;
    window.fetch = (input, ...rest) => {
      if (String(input).includes('/api/stocks/minutes?')) {
        window.minuteRequests++;
        if (window.minuteFailure) return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 404 }));
      }
      if (String(input).endsWith('/api/stocks')) {
        if (window.stockFailure === 'offline') return Promise.reject(new TypeError('offline'));
        return Promise.resolve(Response.json({ quotes: [
          { code: 'sh000001', name: 'Shanghai Composite', price: 3377, changePct: 0.8 },
          { code: 'hk00700', name: '腾讯控股', englishName: 'TENCENT', price: 410.8, changePct: -0.29 },
        ], error: window.stockFailure === 'partial' ? 'incomplete quotes' : null }));
      }
      return fetchDemo(input, ...rest);
    };
  });
  await page.clock.fastForward(61_000);
  await expect(charts.locator('.sc-pct').first()).toHaveText('+0.80%');
  await expect.poll(() => page.evaluate(() => window.minuteRequests)).toBe(2);

  const listStatus = page.locator('.w-stocks .w-title .w-sub');
  const chartStatus = page.locator('.sc-status');
  const stale = 'Some data may be stale';
  await page.evaluate(() => { window.stockFailure = 'partial'; });
  await page.clock.fastForward(61_000);
  await expect(listStatus).toHaveText(stale);
  await expect(chartStatus).toHaveText(stale);
  await expect(charts.locator('canvas')).toHaveCount(2);
  await page.evaluate(() => { window.stockFailure = null; window.minuteFailure = true; });
  await page.clock.fastForward(61_000);
  await expect(listStatus).not.toHaveText(stale);
  await expect(chartStatus).toHaveText(stale);
  await page.evaluate(() => { window.minuteFailure = false; });
  await page.clock.fastForward(61_000);
  await expect(chartStatus).toBeHidden();
  await page.evaluate(() => { window.stockFailure = 'offline'; });
  await page.clock.fastForward(61_000);
  await expect(listStatus).toHaveText(stale);
  await expect(chartStatus).toHaveText(stale);
  await expect(page.locator('.fx-list')).toContainText('Shanghai Composite');
  expect(errors).toEqual([]);
});

test('stock search adds results once and allows removal without entering a ticker', async ({page}) => {
  await page.goto('/settings/#s/data/stocks');
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (input,...rest) => String(input).endsWith('/stock-search')
      ? Promise.resolve(Response.json([{code:'usaapl',symbol:'AAPL',name:'애플',exchange:'NASDAQ'}]))
      : original(input,...rest);
  });
  await page.fill('#stockQuery', '애플');
  await page.press('#stockQuery', 'Enter');
  const result = page.locator('#stockResults button');
  await expect(result).toContainText('AAPL');
  await result.click();
  await expect(result).toHaveAttribute('aria-disabled','true');
  await expect(page.locator('#stockSymbols')).toHaveValue(/usaapl/);
  await page.locator('.stock-chip').filter({ hasText: /애플|AAPL/i }).click();
  await expect(page.locator('#stockSymbols')).not.toHaveValue(/usaapl/);
});

async function slidePanel(page, reducedMotion = 'no-preference', language = 'en') {
  await page.emulateMedia({ reducedMotion });
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
  await page.addInitScript(language => {
    const config = JSON.stringify({
      display: { language }, night: { enabled: false }, rules: [], shortcuts: [],
      pages: [{ id: 'home', title: 'Home', widgets: [
        { id: 'quote', type: 'stocks', x: 0, y: 0, w: 2, h: 2, options: { mode: 'slide' } },
      ] }],
    });
    for (const key of ['cfg', 'pb-demo-config']) localStorage.setItem(key, config);
    window.slides = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.classList.contains('sc-values')) window.slides++;
      return animate.apply(this, args);
    };
  }, language);
  await page.goto('/panel/');
  const slide = page.locator('.sc-slide');
  await expect(slide.locator('.sc-symbol')).toHaveText('000001');
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.quotes = [
      { code: 'usdemo', price: 125.55, market: 'US', changePct: 1.55, session: 'post', trading: true },
      { code: 'kr000010', price: 1234567, market: 'KR', changePct: -2.5, session: 'pre', trading: true },
    ];
    window.fetch = (input, ...rest) => String(input).endsWith('/api/stocks')
      ? Promise.resolve(Response.json({ quotes: window.quotes, error: window.failed }))
      : fetch(input, ...rest);
  });
  await page.clock.runFor(6000);
  await expect(slide.locator('.sc-symbol')).toHaveText('DEMO');
  return slide;
}

test('the stock slide rotates independently of prices and supports pause, next and wraparound', async ({ page }) => {
  const slide = await slidePanel(page);
  await expect(slide.locator('.sc-price')).toHaveText('$125.55');
  await expect(slide.locator('.sc-percent')).toHaveText('+1.55%');
  await expect(slide.locator('.sc-note')).toContainText(/after/i);
  const before = await page.evaluate(() => window.slides);
  await page.clock.runFor(5000);
  await expect(slide.locator('.sc-symbol')).toHaveText('000010');
  await expect(slide.locator('.sc-price')).toHaveText('₩1,234,567');
  await expect(slide.locator('.sc-percent')).toHaveText('-2.50%');
  expect(await page.evaluate(() => window.slides)).toBe(before + 1);
  expect(await slide.locator('.sc-values > *').evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth + 1))).toBeTruthy();
  await slide.getByRole('button', { name: /Pause/ }).click();
  await page.evaluate(() => { window.quotes[1].price = 90000; });
  await page.clock.runFor(6000);
  await expect(slide.locator('.sc-price')).toHaveText('₩90,000');
  expect(await page.evaluate(() => window.slides)).toBe(before + 1);
  await slide.getByRole('button', { name: /Next stock/ }).click();
  await expect(slide.locator('.sc-symbol')).toHaveText('DEMO');
  await slide.locator('.sc-next').press('ArrowLeft');
  await expect(slide.locator('.sc-symbol')).toHaveText('000010');
  await slide.getByRole('button', { name: /Resume/ }).click();
  await page.clock.runFor(5000);
  await expect(slide.locator('.sc-symbol')).toHaveText('DEMO');
});

test('reduced motion, single, stale and empty stock slides', async ({ page }) => {
  const slide = await slidePanel(page, 'reduce');
  await page.clock.runFor(5000);
  await expect(slide.locator('.sc-symbol')).toHaveText('000010');
  expect(await page.evaluate(() => window.slides)).toBe(0);
  await page.evaluate(() => { window.quotes.pop(); });
  await page.clock.runFor(6000);
  await expect(slide.locator('button:visible')).toHaveCount(0);
  await page.evaluate(() => { window.quotes = []; window.failed = true; });
  await page.clock.runFor(6000);
  await expect(slide.locator('.sc-note')).toHaveClass(/old/);
  await expect(slide.locator('.sc-symbol')).toHaveText('DEMO');
  await page.evaluate(() => { window.failed = false; });
  await page.clock.runFor(6000);
  await expect(slide).toBeHidden();
  await expect(page.locator('.w-stocks .empty')).toBeVisible();
});

test('tablet slides keep the chart with the current ticker even if a request arrives late', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const slide = await slidePanel(page, 'reduce');
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (url, ...args) => {
      if (!String(url).includes('/api/stocks/minutes?')) return original(url, ...args);
      if (String(url).endsWith('kr000010')) return new Promise(resolve => {
        window.finishMinutes = () => resolve(Response.json({ points: [['0800', 90], ['0810', 92]] }));
      });
      return Promise.resolve(Response.json({ points: [['1700', 120], ['1730', 125]] }));
    };
    window.quotes[0].session = 'overnight';
  });
  const chart = slide.getByRole('img');
  const next = slide.locator('.sc-next');
  await next.click();
  await expect.poll(() => page.evaluate(() => !!window.finishMinutes)).toBeTruthy();
  const price = await slide.locator('.sc-price').boundingBox();
  const button = await next.boundingBox();
  await expect(chart).toHaveCount(0);
  await next.click();
  await page.clock.runFor(4500);
  await expect(slide.locator('.sc-note')).toHaveText('Overnight');
  await expect(chart).toHaveAttribute('aria-label', /DEMO.*17:00.*17:30/);
  await page.evaluate(() => window.finishMinutes());
  await expect(chart).toHaveAttribute('aria-label', /DEMO.*17:00.*17:30/);
  await next.click();
  await expect(chart).toHaveAttribute('aria-label', /000010.*08:00.*08:10/);
  expect(await slide.locator('.sc-price').boundingBox()).toEqual(price);
  expect(await next.boundingBox()).toEqual(button);
  expect((await chart.boundingBox()).y).toBeGreaterThan(price.y + price.height);
  expect(await chart.evaluate(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v))).toBeTruthy();
  await page.setViewportSize({ width: 760, height: 360 });
  await expect(chart).toHaveCount(0);
  await expect(slide.locator('.sc-price')).toBeVisible();
});


test('Korean overnight quotes show the first trade without waiting for a second tick', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const slide = await slidePanel(page, 'reduce', 'ko');
  await slide.locator('.sc-pause').click();
  await page.evaluate(() => {
    const original = window.fetch;
    window.quotes[0].session = 'overnight';
    window.fetch = (url, ...args) => String(url).includes('/api/stocks/minutes?')
      ? Promise.resolve(Response.json({ points: [['2102', 125.55]] })) : original(url, ...args);
  });
  await page.clock.runFor(6000);
  await expect(slide.locator('.sc-note')).toHaveText('주간거래');
  await expect(slide.locator('.sc-trend-range')).toHaveText('21:02 ET');
  await expect(slide.locator('.sc-trend-hint')).toBeHidden();
  await expect(slide.getByRole('img')).toBeVisible();
});
