// The phone and iPad use the same page picker. The shell supplies the
// computer list, but only Android can turn pages with the volume keys.
const { test, expect } = require('@playwright/test');

async function open(page, { ipad = false, count = 8, language = 'ko', volumeKeys = true, offline = false, hour12 = false } = {}) {
  await page.addInitScript(({ ipad, count, language, volumeKeys, hour12 }) => {
    if (window !== top) return;
    window.__phoneboxIOS = ipad;
    window.Android = {
      pcs: () => JSON.stringify([{ id: 'a', name: 'MacBook Pro', active: true }, { id: 'b', name: 'Mac mini' }]),
      connectionSettings() { window.openedSettings = true; },
      ...(ipad ? {} : { openBridge() {}, setVolumeKeys() {} }),
    };
    const titles = ['홈', '자주 쓰는 단축키', '회의', 'Orca 세션', '음악', '작업 알림과 오늘의 일정', '모니터링', '주가', '집중'];
    const pages = titles.slice(0, count).map((title, i) => ({
      id: 'p' + i, title, widgets: [{ type: 'note', id: 'note' + i, x: 0, y: 0, w: 12, h: 6, options: { text: title } }],
    }));
    localStorage.setItem('pb-demo-config', JSON.stringify({
      night: { enabled: false }, display: { language, volumeKeys, hour12, idleReturnSec: 0 },
      pages, rules: [], shortcuts: [], bridge: { supported: true },
    }));
  }, { ipad, language, count, volumeKeys, hour12 });
  await page.goto('/panel/');
  await expect(page.locator('#dots i')).toHaveCount(count);
  await page.evaluate(async offline => {
    const panel = await import('/panel/main.js');
    window.onAppPause(true); // advance the simulated computer only when the test says to
    panel.setOnline(!offline);
  }, offline);
  await page.locator('#dots .page-all').press('Enter');
  await expect(page.locator('.ov-tile.on')).toBeFocused();
}

const positions = page => page.locator('.ov-head button:visible, #ovPcs button, .ov-tile').evaluateAll(items =>
  items.map(item => {
    const { x, y, width, height } = item.getBoundingClientRect();
    return [x, y, width, height];
  }));

for (const [width, height] of [[760, 360], [390, 844]]) {
  test('a reconnect or a rule update does not move the page under a finger at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { ipad: width === 390, offline: true });
    const before = await positions(page);
    await expect(page.locator('#ovRules')).toBeDisabled();
    for (const paused of [false, true, false]) {
      await page.evaluate(async paused => {
        const panel = await import('/panel/main.js');
        panel.applyState({ ...panel.D.state, ts: Date.now(), rulesPaused: paused ? Date.now() + 3600000 : 0 });
      }, paused);
      await expect(page.locator('#ovRules')).toBeEnabled();
      await expect(page.locator('#ovRules')).toHaveAccessibleName(paused ? /재개/ : /규칙/);
      expect(await positions(page)).toEqual(before);
    }
    if (width === 760) await expect(page.locator('.ov-tile').last()).toBeInViewport({ ratio: 0.99 });
  });
}

test('a two-line page name leaves all eight landscape targets in place', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 360 });
  await open(page);
  const before = await positions(page);
  await page.evaluate(async () => {
    const panel = await import('/panel/main.js');
    panel.cfg.pages[5].title = '작업 알림과 오늘의 일정 모아보기';
    panel.buildLayout();
  });
  const tile = page.locator('.ov-tile').nth(5);
  await expect(tile).toHaveText(/오늘의 일정 모아보기/);
  expect(await tile.locator('.ov-name').evaluate(el =>
    Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)))).toBe(2);
  expect(await positions(page)).toEqual(before);
  await expect(page.locator('.ov-tile').last()).toBeInViewport({ ratio: 0.99 });
  const [preview, panel] = await page.evaluate(() => {
    const ratio = node => node.clientWidth / node.clientHeight;
    return [ratio(document.querySelectorAll('.ov-map')[5]), ratio(document.querySelector('#pager .grid'))];
  });
  expect(preview).toBeCloseTo(panel, 1);
});

test('short landscape phones keep two rows of four below the computer switcher', async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 375 });
  await open(page);
  for (const [width, height] of [[667, 375], [640, 360], [568, 320]]) {
    await page.setViewportSize({ width, height });
    const tiles = page.locator('.ov-tile');
    await expect.poll(() => tiles.evaluateAll(items => {
      const grid = document.getElementById('ovGrid');
      const top = items.map(item => item.offsetTop);
      return [top.filter(y => y === top[0]).length, top.filter(y => y === top[7]).length, grid.scrollHeight - grid.clientHeight];
    })).toEqual([4, 4, 0]);
    await expect(tiles.last()).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator('#ovClose')).toBeInViewport({ ratio: 0.99 });
  }
});

test('a translated toolbar keeps words legible and can rotate to a single column', async ({ page }) => {
  await page.setViewportSize({width: 540, height: 300});
  await open(page, {language: 'de'});
  const title = page.locator('#ovTitle');
  expect(await title.evaluate(el =>
    el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThan(2.1);
  await expect(page.locator('#ovClose')).toBeInViewport({ratio: 0.99});
  await page.setViewportSize({width: 188, height: 406});
  const first = page.locator('.ov-tile').first();
  await expect(first).toBeFocused();
  await expect.poll(() => first.evaluate(el =>
    el.clientWidth / el.parentElement.clientWidth)).toBeGreaterThan(0.9);
  await expect(first).toBeInViewport({ratio: 0.99});
});

test('rule updates reserve both clock widths and ignore duplicate taps until the Mac answers', async ({ page }) => {
  await page.setViewportSize({width: 760, height: 360});
  await open(page, {hour12: true});
  const rules = page.locator('#ovRules');
  const before = await positions(page);
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.requests = [];
    window.fetch = (url, init) => {
      if (!String(url).includes('/rules/pause?')) return fetch(url, init);
      window.requests.push(url);
      return new Promise(resolve => {
        window.answer = () => {
          const until = new Date();
          until.setDate(until.getDate() + 1);
          until.setHours(1, 5);
          resolve(Response.json({pausedUntil: +until}));
        };
      });
    };
  });
  await rules.click();
  await expect(rules).toHaveAttribute('aria-busy', 'true');
  await rules.click();
  expect(await page.evaluate(() => window.requests.length)).toBe(1);
  await page.evaluate(() => window.answer());
  await expect(rules).toHaveAccessibleName(/1:05 AM/);
  expect(await positions(page)).toEqual(before);
  await page.evaluate(async () => {
    const panel = await import('/panel/main.js');
    const until = new Date();
    until.setDate(until.getDate() + 1);
    until.setHours(23, 59);
    panel.applyState({ ...panel.D.state, ts: Date.now(), rulesPaused: +until });
  });
  await expect(rules).toHaveAccessibleName(/11:59 PM/);
  expect(await positions(page)).toEqual(before);
});

test('iPad keeps all nine previews in view and opens paired computers without Android instructions', async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await open(page, { ipad: true, count: 9 });
  await expect(page.locator('#ovHint')).toBeHidden();
  await expect(page.locator('#ovAod')).toHaveAccessibleName('시계 화면');
  await expect(page.locator('#ovPcs [aria-current="true"]')).toHaveText('MacBook Pro');
  await expect(page.locator('.ov-tile').last()).toBeInViewport({ ratio: 0.99 });
  await page.locator('#overview').getByRole('button', { name: '컴퓨터', exact: true }).click();
  expect(await page.evaluate(() => window.openedSettings)).toBe(true);
  await expect(page.locator('#overview')).toBeHidden();
});

test('the keyboard can explore pages, rotate and commit once without moving the panel behind the picker', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 360 });
  await open(page, { ipad: true });
  const tile = i => page.locator('.ov-tile').nth(i);
  await page.keyboard.press('Tab');
  await expect(tile(1)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tile(5)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tile(4)).toBeFocused();
  await page.keyboard.press('End');
  await expect(tile(7)).toBeFocused();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(tile(7)).toBeFocused();
  await expect(tile(7)).toBeInViewport({ ratio: 0.99 });
  await expect(tile(0)).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Tab');
  await expect(page.locator('#ovRules')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(tile(7)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#overview')).toBeHidden();
  await expect(page.locator('#dots .page-all')).toBeFocused();
  await expect(page.locator('#dots i').nth(7)).toHaveClass(/on/);
});

test('a live configuration update between down and up does not swallow the page selection', async ({ page }) => {
  await open(page);
  const tile = page.locator('.ov-tile').nth(2);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.evaluate(async () => {
    const panel = await import('/panel/main.js');
    panel.cfg.pages[1].title = '변경한 제목';
    panel.buildLayout();
  });
  await expect(page.locator('.ov-tile').nth(1)).toContainText('변경한 제목');
  await page.mouse.up();
  await expect(page.locator('#overview')).toBeHidden();
  await expect(page.locator('#dots i').nth(2)).toHaveClass(/on/);
});

test('at 200% zoom on a 375px phone the controls and the current page fit without horizontal overflow', async ({page}) => {
  await page.setViewportSize({width:188, height:406});
  await open(page, {hour12:true});
  await expect(page.locator('.ov-tile.on')).toBeInViewport({ratio:0.99});
  await expect(page.locator('#ovPcs [aria-current]')).toHaveAttribute('data-position','1/2');
  await expect(page.locator('#ovClose')).toBeInViewport({ratio:0.99});
  // Depending on the available typeface, the actions take two or three rows.
  // Exercise the taller layout even on systems with compact Korean glyphs.
  await page.addStyleTag({content: '#overview .ov-tools .ov-pc { flex-basis: 100%; }'});
  await expect(page.locator('.ov-tile.on')).toBeInViewport({ratio:0.99});
  await expect(page.locator('#ovClose')).toBeInViewport({ratio:0.99});
  expect(await page.locator('#overview, .ov-head, .ov-tools, #ovGrid, .ov-name').evaluateAll(nodes =>
    nodes.every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
  await page.keyboard.press('End');
  const last = page.locator('.ov-tile').last();
  await expect(last).toBeInViewport({ratio:0.99});
  const before = await positions(page);
  await page.evaluate(async () => (await import('/panel/main.js')).buildLayout());
  await expect(last).toBeFocused();
  expect(await positions(page)).toEqual(before);
});

test('a touch that clears keyboard focus cannot navigate behind the chooser', async ({page}) => {
  await page.setViewportSize({width:1194, height:834});
  await open(page, {volumeKeys:false});
  await expect(page.locator('#ovHint')).toBeHidden();
  for (const key of ['ArrowLeft', 'Tab']) {
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press(key);
    await expect(page.locator('.ov-tile.on')).toBeFocused();
    await expect(page.locator('#overview')).toBeVisible();
  }
});

test('short metric names distinguish gauges on a landscape phone without relying on color', async ({page}) => {
  await page.setViewportSize({width:760, height:360});
  await open(page);
  await page.evaluate(async () => {
    const panel = await import('/panel/main.js');
    panel.cfg.pages[2].widgets = ['cpu', 'ram', 'gpu'].map((metric, i) => ({
      type:'gauge', id:metric, x:i * 4, y:0, w:4, h:6, options:{metric}
    }));
    panel.buildLayout();
  });
  const labels = page.locator('.ov-tile').nth(2).locator('.ov-metric small:visible');
  await expect(labels).toHaveText(['CPU', 'RAM', 'GPU']);
  expect(await labels.evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
});

test('right-to-left navigation follows the visible row and preserves Android hardware keys', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, { language: 'ar' });
  await expect(page.locator('#ovHint')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.ov-tile').nth(1)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.locator('.ov-tile').first()).toBeFocused();
  await page.evaluate(() => window.onAndroidKey('next'));
  await expect(page.locator('#overview')).toBeHidden();
  await expect(page.locator('#dots i').nth(1)).toHaveClass(/on/);
});
