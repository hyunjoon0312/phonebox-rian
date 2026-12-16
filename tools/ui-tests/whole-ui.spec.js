const { test, expect } = require('@playwright/test');

for (const [width, height] of [[375, 812], [780, 360]]) {
  test('the overview keeps the current page visible and labels inside their tiles at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/panel/');
    await expect.poll(() => page.locator('#dots i').count()).toBeGreaterThan(10);
    const opener = page.locator('#dots .page-all');
    await opener.focus();
    await page.keyboard.press('Enter');
    const tiles = page.locator('.ov-tile');
    await expect(tiles.first()).toBeFocused();
    expect(await tiles.evaluateAll(rows => rows.every(row => {
      const tile = row.getBoundingClientRect(), name = row.querySelector('.ov-name').getBoundingClientRect();
      return name.height >= 14 && name.bottom <= tile.bottom && name.top >= row.querySelector('.ov-map').getBoundingClientRect().bottom;
    }))).toBeTruthy();
    await tiles.last().click();
    await expect(opener).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tiles.last()).toBeFocused();
    await expect(tiles.last()).toBeInViewport({ ratio: 0.99 });
    await page.keyboard.press('Tab');
    await expect(page.locator('#overview button:focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  });
}

test('dismissing the overview after a WebKit pointer blur restores the opener without stealing focus', async ({ page }) => {
  await page.goto('/panel/');
  const opener = page.locator('#dots .page-all');
  const close = page.locator('#ovClose');
  await opener.press('Enter');
  await expect(page.locator('.ov-tile.on')).toBeFocused();
  // WebKit can blur the selected tile on pointer down without focusing the button being clicked.
  await close.evaluate(button => {
    document.activeElement.blur();
    button.click();
  });
  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ov-tile.on')).toBeFocused();
  const other = page.locator('#dots .page-pause');
  await other.focus();
  await close.evaluate(button => button.click());
  await expect(other).toBeFocused();
});

for (const language of ['ko', 'en', 'ar']) {
  test('the narrow editors fit and retain keyboard selection in ' + language, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/settings/');
    await page.evaluate(async language => {
      const cfg = await (await fetch('/api/settings')).json();
      cfg.display = { ...cfg.display, language };
      await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg) });
    }, language);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    for (const hash of ['rules', 'shortcuts', 'pages']) {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await expect(page.locator('#' + hash)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      const item = page.locator(hash === 'pages' ? '#pageTabs .ptab' : '.deck .key').nth(1);
      if (hash === 'rules') {
        await expect(page.locator('.rule input[max="30"]').first()).toHaveAccessibleName(/.+/);
        continue;
      }
      await item.press('Enter');
      await expect(item).toBeFocused();
      await expect(item).toHaveAttribute('aria-pressed', 'true');
    }
    expect(await page.locator('#pageTabs').evaluate(el => el.scrollWidth > el.clientWidth)).toBeTruthy();
    const widget = page.locator('#canvas .wb').first();
    await widget.press('Space');
    await expect(widget).toHaveAttribute('aria-pressed', 'true');
  });
}

test('shortcut buttons have separate touch targets on small phones', async ({ page }) => {
  await page.goto('/settings/#shortcuts');
  for (const width of [320, 375, 414]) {
    await page.setViewportSize({ width, height: 740 });
    await expect(page.locator('.deck .key').first()).toBeVisible();
    expect(await page.locator('.deck .key').evaluateAll(keys => {
      const boxes = keys.map(k => k.getBoundingClientRect());
      return boxes.every((a, i) => a.left >= 0 && a.right <= innerWidth &&
        boxes.every((b, j) => i === j || a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top));
    })).toBeTruthy();
  }
});

test('a cancelled clear keeps every widget and the page editor can expand its instructions', async ({ page }) => {
  await page.goto('/settings/#pages');
  const lead = page.locator('#pages > .lead');
  await lead.press('Enter');
  await expect(lead).toHaveAttribute('aria-expanded', 'true');
  const widgets = page.locator('#canvas .wb');
  await expect(widgets.first()).toBeVisible();
  const count = await widgets.count();
  await page.locator('#peHead .page-more summary').click();
  const clear = page.locator('#peHead').getByRole('button', { name: 'Clear', exact: true });
  page.once('dialog', dialog => dialog.dismiss());
  await clear.click();
  await expect(widgets).toHaveCount(count);
  page.once('dialog', dialog => dialog.accept());
  await clear.click();
  await expect(widgets).toHaveCount(0);
});
