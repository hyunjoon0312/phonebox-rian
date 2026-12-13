const { test, expect } = require('@playwright/test');

const lock = (x, y, size) => ({ id: 'key-' + x, type: 'screen-lock', x, y, w: size, h: size, options: {} });

async function seed(page, widgets) {
  await page.goto('/panel/style.css');
  await page.evaluate(widgets => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      display: { language: 'ko' }, night: { enabled: false }, shortcuts: [], rules: [],
      pages: [{ id: 'home', title: 'Home', widgets }]
    }));
  }, widgets);
}

test('lock tiles show a scalable icon and send one request until completion', async ({ page }) => {
  await seed(page, [lock(0, 0, 1), lock(1, 0, 2)]);
  await page.goto('/panel/');
  const keys = page.getByRole('button', { name: '연결된 컴퓨터 화면 잠금' });
  await expect(keys).toHaveCount(2);
  await expect(keys.first()).toHaveText('');
  await expect(keys.last()).toHaveText('화면 잠금');
  for (const [width, height] of [[780, 360], [1180, 820], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(keys.last().locator('span')).toBeVisible();
    for (const key of [keys.first(), keys.last()]) {
      await expect(key.locator('svg path').first()).toBeVisible();
      expect(await key.evaluate(b => b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight)).toBe(true);
    }
    if (process.env.PB_SHOTS) await page.screenshot({path: process.env.PB_SHOTS + '/' + width + '.png', clip: {x:0,y:0,width:360,height:295}});
  }
  // Intercept the command even though this spec runs only against the static demo.
  await page.evaluate(() => {
    const original = window.fetch;
    window.commands = [];
    window.fetch = (input, init) => {
      const url = new URL(input, location.href);
      if (!url.pathname.startsWith('/agent/api/controls/command/')) return original(input, init);
      window.commands.push([url.pathname, init.method]);
      return new Promise(resolve => { window.finishLock = ok => resolve(Response.json({ ok })); });
    };
  });
  await keys.first().click();
  await expect(keys.first()).toBeDisabled();
  await keys.first().evaluate(key => key.click());
  expect(await page.evaluate(() => window.commands)).toEqual([['/agent/api/controls/command/lock', 'POST']]);
  await page.evaluate(() => window.finishLock(true));
  await expect(keys.first()).toBeEnabled();
  await keys.last().press('Enter');
  await page.evaluate(() => window.finishLock(false));
  await expect(page.getByText(/잠금 여부를 확인할 수 없습니다/)).toBeVisible();
  await expect(keys.last()).toBeEnabled();
});

test('editor offers only one or four cells, expands inward at edges and rejects collisions', async ({ page }) => {
  await page.setViewportSize({width: 1440, height: 980});
  await seed(page, [lock(11, 5, 1), lock(0, 0, 1), lock(1, 0, 1)]);
  await page.goto('/settings/#pages');
  const tile = page.locator('.wb[data-i="0"]');
  await tile.click();
  const size = page.getByLabel('위젯 크기', { exact: true });
  await expect(size.locator('option')).toHaveCount(2);
  await size.selectOption('2');
  await expect(tile).toHaveCSS('grid-area', '5 / 11 / span 2 / span 2');
  await size.selectOption('1');
  await expect(tile).toHaveCSS('grid-area', '5 / 11 / span 1 / span 1');
  await page.locator('.wb[data-i="1"]').click();
  await size.selectOption('2');
  await expect(size).toHaveValue('1');
  await page.locator('#palSearch').fill('화면 잠금');
  await page.locator('#palette .pal', {hasText: '화면 잠금'}).first().click();
  await expect(page.locator('.wb')).toHaveCount(4);
  await expect(size).toHaveValue('1');
});
