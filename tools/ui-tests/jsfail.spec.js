const { test, expect } = require('@playwright/test');

// The red box at the bottom of the panel (index.html) reports what breaks the panel itself. A widget's image that
// fails to load is the widget's to handle and must not put it up for good (#200).
test('a widget image that fails to load does not show the failure box', async ({ page }) => {
  await page.goto('/panel/');
  await page.waitForFunction(() => window.__pbUp === true);
  await page.evaluate(() => {
    const img = document.createElement('img');
    img.id = 'broken-cover';
    img.src = '/panel/missing-cover-on-purpose.png'; // a 404 (the demo answers /agent/api/art itself)
    document.body.append(img);
  });
  // the load has failed once the image is complete without any pixels
  await page.waitForFunction(() => { const i = document.getElementById('broken-cover'); return i.complete && i.naturalWidth === 0; });
  await page.waitForTimeout(100);
  await expect(page.locator('#jsfail')).toBeHidden();
});

test('a script that fails to load is still reported, and a tap puts the box away', async ({ page }) => {
  await page.goto('/panel/');
  await page.waitForFunction(() => window.__pbUp === true);
  await page.evaluate(() => new Promise((resolve) => {
    const s = document.createElement('script');
    s.onerror = () => setTimeout(resolve, 50);
    s.src = '/panel/missing-on-purpose.js';
    document.body.append(s);
  }));
  const box = page.locator('#jsfail');
  await expect(box).toBeVisible();
  await expect(box).toContainText('LOAD FAIL');
  await box.click();
  await expect(box).toBeHidden();
  // a new problem shows it again, without the old line
  await page.evaluate(() => window.__pbFail('ERR something new'));
  await expect(box).toHaveText('ERR something new');
});

test('a slow module still offers reload without a false failure, then clears the status', async ({ page }) => {
  await page.clock.install();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/panel/main.js', async route => { await gate; await route.continue(); });
  try {
    await page.goto('/panel/', { waitUntil: 'commit' });
    await expect(page.locator('#pbLoad')).toBeVisible();
    await expect(page.locator('#pbRetry')).toBeHidden();
    await page.clock.fastForward(8200);
    await expect(page.locator('#pbRetry')).toBeVisible();
    await expect(page.locator('#jsfail')).toBeHidden();
  } finally {
    release();
  }
  await page.waitForFunction(() => window.__pbUp);
  await expect(page.locator('#pager .page').first()).toBeVisible();
  await expect(page.locator('#pbStartup')).toBeHidden();
  await expect(page.locator('#jsfail')).toBeHidden();
});

test('failed startup keeps the real error and can reload from the keyboard', async ({ page }) => {
  // WebKit may request the same module twice on the first navigation.
  const unavailable = route => route.abort();
  await page.route('**/panel/main.js', unavailable);
  await page.goto('/panel/');
  await expect(page.locator('#jsfail')).toContainText('LOAD FAIL');
  await expect(page.locator('#pbLoad')).toContainText('could not start');
  await page.setViewportSize({ width: 568, height: 320 });
  await page.evaluate(() => window.__pbFail('ERR ' + 'More details. '.repeat(120)));
  const retry = page.locator('#pbRetry');
  await expect(retry).toBeVisible();
  await retry.click({ trial: true });
  await retry.focus();
  await page.unroute('**/panel/main.js', unavailable);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__pbUp);
  await expect(page.locator('#pager .page').first()).toBeVisible();
  await expect(page.locator('#jsfail')).toBeHidden();
  await expect(retry).toBeHidden();
});

for (const mode of ['first', 'cached', 'offline', 'stalled']) {
  test('startup shows the right layout while connecting · ' + mode, async ({ page }) => {
    await page.clock.install();
    await page.addInitScript(mode => {
      const cfg = { night: { enabled: false }, display: { language: 'en' }, pages: [{ id: 'personal', title: 'Mine', widgets: [] }] };
      localStorage.setItem('pb-demo-config', JSON.stringify(cfg));
      if (mode === 'cached') localStorage.setItem('cfg', JSON.stringify(cfg));
      const gate = new Promise(resolve => { window.releaseLayout = resolve; });
      const observer = new MutationObserver(() => {
        if (document.querySelector('.page[data-id="home"]')) window.sawFallback = true;
      });
      observer.observe(document, { childList: true, subtree: true });
      let send = window.fetch;
      Object.defineProperty(window, 'fetch', {
        configurable: true, get() { return send; },
        set(value) {
          send = async (url, ...args) => {
            if (String(url).includes('/api/state') && mode === 'offline') throw new Error('offline');
            if (String(url).endsWith('/api/config')) await gate;
            return value(url, ...args);
          };
        },
      });
    }, mode);
    await page.goto('/panel/');
    await page.waitForFunction(() => window.__pbUp);
    const home = page.locator('#pager .page');
    if (mode === 'stalled') await page.clock.fastForward(1600);
    if (mode === 'offline' || mode === 'stalled') {
      await expect(home.first()).toHaveAttribute('data-id', 'home');
      await expect(page.locator('#pbStartup')).toBeHidden();
      if (mode === 'offline') return;
    } else if (mode === 'cached') {
      await expect(home.first()).toHaveAttribute('data-id', 'personal');
      await expect(page.locator('#pbStartup')).toBeHidden();
    } else {
      await expect(page.locator('#pbLoad')).toBeVisible();
      await expect(home).toHaveCount(0);
    }
    await page.evaluate(() => window.releaseLayout());
    await expect(home.first()).toHaveAttribute('data-id', 'personal');
    await expect(page.locator('#pbStartup')).toBeHidden();
    await expect(page.locator('#jsfail')).toBeHidden();
    if (mode !== 'stalled') expect(await page.evaluate(() => !!window.sawFallback)).toBe(false);
  });
}
