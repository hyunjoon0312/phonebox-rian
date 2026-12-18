const { test, expect } = require('@playwright/test');

// /panel/?device=<id>: the browser panel sends that id like the app does, so the agent gives it that device's pages
// and home page. The demo answers the panel's requests inside the page, so the headers are read from the module.
const headers = (page) => page.evaluate(async () => ({ ...(await import('/panel/main.js')).PANEL_HEADERS }));

async function load(page, url, config = {}) {
  await page.goto('/panel/style.css');
  await page.evaluate((config) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [],
      pages: [{ id: 'a', title: 'A', widgets: [] }, { id: 'b', title: 'B', widgets: [] }],
      ...config, display: { idleReturnSec: 0, ...(config.display || {}) } }));
  }, config);
  await page.goto(url);
  await expect(page.locator('#pager .page')).toHaveCount(2);
}

test('a device name in the address is sent with every request', async ({ page }) => {
  await load(page, '/panel/?device=monitor');
  const h = await headers(page);
  expect(h['X-PhoneBox-Device']).toBe('monitor');
  expect(h['X-PhoneBox-Panel']).toBe('1');
});

test('without a device, or with a name the agent would refuse, nothing is sent', async ({ page }) => {
  for (const url of ['/panel/', '/panel/?device=../etc', '/panel/?device=' + 'a'.repeat(33)]) {
    await load(page, url);
    expect(await headers(page)).toEqual({ 'X-PhoneBox-Panel': '1' });
  }
});

test("the device's own home page wins over the global one", async ({ page }) => {
  const homeIndex = () => page.evaluate(async () => (await import('/panel/main.js')).homeIndex());
  await load(page, '/panel/?device=monitor', { display: { homePage: 'a' } });
  expect(await homeIndex()).toBe(0);
  await load(page, '/panel/?device=monitor', { homePage: 'b', display: { homePage: 'a' } });
  expect(await homeIndex()).toBe(1);
});

test('the panel opens on the home page (#1017)', async ({ page }) => {
  // the device's own home page, the one for all devices, and none (the first page)
  await load(page, '/panel/?device=monitor', { homePage: 'b' });
  await expect(page.locator('#dots i').nth(1)).toHaveClass('on');
  await load(page, '/panel/?device=monitor', { display: { homePage: 'b' } });
  await expect(page.locator('#dots i').nth(1)).toHaveClass('on');
  await load(page, '/panel/?device=monitor');
  await expect(page.locator('#dots i').nth(0)).toHaveClass('on');
  await expect(page.locator('#dots i.on')).toHaveCount(1);
});

test("the agent's home page wins over the cached one the app opened with (#1017)", async ({ page }) => {
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    localStorage.clear();
    const pages = [{ id: 'a', title: 'A', widgets: [] }, { id: 'b', title: 'B', widgets: [] }];
    // what the panel kept from its last run names A; the agent now says B
    localStorage.setItem('cfg', JSON.stringify({ pages, shortcuts: [], night: { enabled: false }, homePage: 'a', display: { idleReturnSec: 0 } }));
    localStorage.setItem('pb-demo-config', JSON.stringify({ pages, shortcuts: [], night: { enabled: false }, homePage: 'b', display: { idleReturnSec: 0 } }));
  });
  await page.goto('/panel/?device=monitor');
  await expect(page.locator('#dots i').nth(1)).toHaveClass('on');
});

test('Settings › Phones: a device home page lists its own pages, and empty follows the home page of all devices', async ({ page }) => {
  await page.goto('/settings/#general');
  const card = page.locator('#phoneList .phone-row').first();
  await expect(card).toBeVisible();
  const select = card.locator('select[data-field="homePage"]');
  // empty is not "the first page": it is whatever Page switching sets for every device
  await expect(select.locator('option').first()).toHaveText('Same as all devices');
  await expect(select).toHaveValue('');
  // the choices follow the pages the device shows: take one page off and it is no longer offered
  const all = await select.locator('option').count();
  await card.locator('label.check', { hasText: 'Shows all pages' }).locator('input').uncheck();
  const first = card.locator('.phone-pages label.check').first();
  const title = (await first.textContent()).trim();
  await first.locator('input').focus();
  await page.keyboard.press('Space');
  // the list is rebuilt to update the choices; the keyboard stays on the box just changed
  await expect(card.locator('.phone-pages input').first()).toBeFocused();
  await expect(card.locator('.phone-pages input').first()).not.toBeChecked();
  await expect(select.locator('option')).toHaveCount(all - 1);
  expect((await select.locator('option').allTextContents()).map((s) => s.trim())).not.toContain(title);
  await select.selectOption({ index: 1 });
  await expect(page.locator('#save')).toBeEnabled();
});

test('Settings › Phones: each device can override idle dim and pixel shift', async ({ page }) => {
  await page.goto('/settings/#general');
  const card = page.locator('#phoneList .phone-row').first();
  await expect(card).toBeVisible();
  // Controls are properly associated with their labels for assistive technologies
  const dim = card.getByLabel('Dim when idle (minutes)');
  const shift = card.getByLabel('Pixel shift');
  await expect(dim).toHaveValue('');
  await expect(dim).toHaveAttribute('placeholder', 'Same as all devices');
  await expect(shift).toHaveValue('');
  await expect(shift.locator('option').first()).toHaveText('Same as all devices');

  // Exponent notation parses as the full number (1e2 -> 100) before clamping
  await dim.fill('1e2');
  await shift.selectOption('true');
  await expect(page.locator('#save')).toBeEnabled();
  await page.locator('#save').click();
  await expect(page.locator('#save')).toBeDisabled();
  const savedAfterExponent = await page.evaluate(async () => (await (await fetch('/api/settings')).json()).phones);
  expect(savedAfterExponent[0].idleDimMin).toBe(100);
  expect(savedAfterExponent[0].pixelShift).toBe(true);

  await dim.fill('0');
  await shift.selectOption('false');
  await expect(dim).toHaveValue('0');
  await expect(shift).toHaveValue('false');
});

test('Settings › Phones: compact volume is saved only for the selected device', async ({ page }) => {
  await page.goto('/settings/#general');
  const cards = page.locator('#phoneList .phone-row');
  const compact = cards.first().getByLabel('Show 2×2 computer volume widgets as 2×1');
  await expect(compact).not.toBeChecked();
  const stocks = cards.first().getByLabel('Show 2×2 stock slides as 2×1 without a chart');
  await stocks.check();
  await expect(compact).not.toBeChecked();
  await compact.focus();
  await page.keyboard.press('Space');
  await expect(compact).toBeFocused();
  await expect(compact).toBeChecked();
  await expect(cards.nth(1).locator('[data-field="compactVolume"]')).not.toBeChecked();
  await page.locator('#save').click();
  await expect(page.locator('#save')).toBeDisabled();
  await page.reload();
  await expect(compact).toBeChecked();
  await expect(stocks).toBeChecked();
  await expect(cards.nth(1).locator('[data-field="compactStocks"]')).not.toBeChecked();
  await compact.uncheck();
  await page.locator('#save').click();
  await expect(page.locator('#save')).toBeDisabled();
  await page.reload();
  await expect(compact).not.toBeChecked();
});

test('2×1 tablet volume uses the horizontal axis and leaves the phone at 2×2', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const config = {
    phones: [{ id: 'tablet', compactVolume: true }],
    pages: [{ id: 'a', title: 'A', widgets: [
      { id: 'v', type: 'volume', x: 5, y: 3, w: 2, h: 2, options: {} },
    ] }, { id: 'b', title: 'B', widgets: [] }],
  };
  await load(page, '/panel/?device=tablet', config);
  const widget = page.locator('.w-volume'), slider = widget.getByRole('slider');
  await expect(widget).toHaveCSS('grid-row-end', 'span 1');
  await expect(widget).toHaveCSS('grid-column-end', 'span 2');
  await expect(widget).toHaveCSS('--widget-slider-alpha', '0.64');
  await expect(slider).toHaveAttribute('aria-orientation', 'horizontal');
  const r = await slider.boundingBox();
  await page.mouse.move(r.x + r.width * .25, r.y + r.height * .5);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * .75, r.y + r.height * .5);
  await page.mouse.up();
  await expect(slider).toHaveAttribute('aria-valuenow', /^(74|75|76)$/);
  // The slider coalesces drag events. Wait for the demo agent to receive the final value
  // before a mute button can return the pre-drag snapshot.
  const target = Number(await slider.getAttribute('aria-valuenow'));
  await expect.poll(() => page.evaluate(async () =>
    (await (await fetch('/agent/api/state')).json()).audio.volume)).toBe(target);
  const [mute, down, up] = await widget.getByRole('button').all();
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  const level = Number(await slider.getAttribute('aria-valuenow'));
  await down.click();
  await expect(slider).toHaveAttribute('aria-valuenow', String(level - 5));
  await up.click();
  await expect(slider).toHaveAttribute('aria-valuenow', String(level));
  await load(page, '/panel/?device=phone', config);
  await expect(widget).toHaveCSS('grid-row-end', 'span 2');
  await expect(slider).toHaveAttribute('aria-orientation', 'vertical');
  await page.setViewportSize({ width: 760, height: 360 });
  await expect(widget).toHaveCSS('grid-row-end', 'span 2');
  await expect(slider).toHaveAttribute('aria-orientation', 'horizontal');
});

test('a device-specific volume preview changes height without resizing the shared layout', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 850 });
  await page.addInitScript(() => localStorage.setItem('pb-demo-config', JSON.stringify({
    phones: [{ id: 'tablet', compactVolume: true }], display: { language: 'ko' },
    pages: [{ id: 'home', title: 'Home', widgets: [{ id: 'v', type: 'volume', x: 5, y: 3, w: 2, h: 2, options: {} }] }],
    shortcuts: [], rules: [], night: { enabled: false },
  })));
  await page.goto('/settings/#pages');
  await page.locator('#stageSeg [data-v="live"]').click();
  await page.evaluate(async () => {
    const original = window.fetch;
    window.fetch = (url, init) => url === '/api/phones' ? Promise.resolve(new Response(JSON.stringify([
      { id: 'tablet', lastSeen: Date.now(), model: 'Tablet', viewport: { width: 1194, height: 834 } },
    ]))) : original(url, init);
    await loadPhones(false);
  });
  const target = page.locator('#stage .preview-device');
  const volume = page.frameLocator('#previewBox iframe').locator('.w-volume');
  await target.selectOption('tablet');
  await expect(volume).toHaveCSS('grid-row-end', 'span 1');
  await target.selectOption('size:tablet');
  await expect(volume).toHaveCSS('grid-row-end', 'span 2');
  await expect(page.locator('#save')).toBeDisabled();
  expect(await page.evaluate(() => cfg.pages[0].widgets[0].h)).toBe(2);
});

test('compact stock slides are device-specific and do not request a chart on one row', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const config = {
    phones: [{ id: 'pad', compactStocks: true }],
    pages: [{ id: 'home', title: 'Home', widgets: [
      { id: 's', type: 'stocks', x: 0, y: 0, w: 2, h: 2, options: { mode: 'slide' } },
    ] }, { id: "b", title: "B", widgets: [] }],
  };
  await load(page, '/panel/?device=pad', config);
  const widget = page.locator('.w-stocks');
  await expect(widget).toHaveCSS('grid-row-end', 'span 1');
  await expect(widget.locator('.sc-price')).toBeVisible();
  await expect(widget.locator('.sc-trend')).toBeHidden();
  await load(page, '/panel/?device=regular', config);
  await expect(widget).toHaveCSS('grid-row-end', 'span 2');
  await expect(widget.locator('.sc-trend canvas')).toBeVisible();
  await page.setViewportSize({ width: 760, height: 360 });
  await expect(widget.locator('.sc-trend')).toBeHidden();
});

test('device editor frees a cell, persists two independent grids and restores sharing safely', async ({ page }) => {
  await page.setViewportSize({width: 1280, height: 900});
  await page.goto('/panel/style.css');
  await page.evaluate(() => localStorage.setItem('pb-demo-config', JSON.stringify({
    display: { language:'ko' }, shortcuts:[], night:{enabled:false},
    pages:[{id:'home',title:'Home',widgets:[
      {id:'v', type:'volume', x:0, y:0, w:2, h:2},
      {id:'s', type:'stocks', x:2, y:0, w:2, h:2, options:{mode:'slide'}},
    ]},{id:'work', title:'Work', widgets:[]}],
  })));
  await page.goto('/settings/#pages');
  const picker = page.locator('#layoutTarget'), canvas = page.locator('#canvas');
  await expect(picker.locator('option')).toHaveCount(3);
  const [, phone, pad] = await picker.locator('option').evaluateAll(opts => opts.map(o => o.value));
  await picker.selectOption(pad);
  await page.locator('#layoutCols').selectOption('14');
  await page.locator('#layoutRows').selectOption('8');
  await expect(canvas).toHaveAttribute('data-cols','14');
  await expect(canvas).toHaveAttribute('data-rows','8');
  const name = page.locator('#peHead input[type=text]').nth(1);
  await name.fill('Tablet desk');
  await page.evaluate(() => refreshOpenPhonePick());
  await expect(name).toBeFocused();
  expect(await page.evaluate(() => {
    const pages = [structuredClone(curPage()), {widgets:Array.from({length:72}, (_,i)=>({
      type:'screen-lock', x:i%12, y:Math.floor(i/12), w:1, h:1,
    }))}];
    const before = JSON.stringify(pages);
    return !regrid(pages,6,4,14,8) && before === JSON.stringify(pages);
  })).toBe(true);
  for (const i of [0,1]) {
    await canvas.locator('.wb').nth(i).click();
    const height = page.locator('#inspector input[type=number]').nth(3);
    await height.fill('1');
    await height.press('Tab');
    await expect(canvas.locator('.wb').nth(i)).toHaveCSS('grid-row-end','span 1');
  }
  await page.locator('#palette [data-widget="screen-lock"]').first().click();
  await page.evaluate(() => {
    const w = curPage().widgets[2];
    Object.assign(w,{x:0,y:1,w:1,h:1}); renderCanvas(); changed();
  });
  await picker.selectOption(phone);
  await expect(name).toHaveValue('Home');
  await expect(canvas.locator('.wb')).toHaveCount(2);
  await page.locator('#layoutRows').selectOption('7');
  await picker.selectOption('');
  await expect(canvas).toHaveAttribute('data-rows','6');
  await picker.selectOption(pad);
  await page.locator('#save').click();
  await expect(page.locator('#save')).toBeDisabled();
  await page.reload();
  await expect(picker).toHaveValue(pad);
  await expect(name).toHaveValue('Tablet desk');
  await expect(canvas.locator('.wb')).toHaveCount(3);
  await expect(canvas.locator('.wb').nth(0)).toHaveCSS('grid-row-end','span 1');
  await page.locator('#stageSeg [data-v="live"]').click();
  const frame = page.frameLocator('#previewBox iframe');
  await expect(frame.locator('.w-volume')).toHaveCSS('grid-row-end','span 1');
  await expect(frame.locator('html')).toHaveCSS('--pb-cols','14');
  await picker.selectOption(phone);
  await expect(frame.locator('html')).toHaveCSS('--pb-rows','7');
  await expect(frame.locator('.w-volume')).toHaveCSS('grid-row-end','span 2');
  page.once('dialog', d => d.dismiss());
  await page.locator('#layoutReset').click();
  await expect(picker).toHaveValue(phone);
  page.once('dialog', d => d.accept());
  await page.locator('#layoutReset').click();
  await expect(picker).toHaveValue('');
  await page.locator('#revert').click();
  await picker.selectOption(phone);
  await expect(canvas).toHaveAttribute('data-rows','7');
});

test('a device grid drives landscape, rotation, widget size and existing page links', async ({ page }) => {
  await page.setViewportSize({width:1194,height:834});
  const pages = [{id:'pad-home',sourceId:'home',title:'Desk',widgets:[
    {id:'volume',type:'volume',x:12,y:7,w:2,h:1,options:{}},
    {id:'stocks',type:'stocks',x:8,y:6,w:2,h:2,options:{mode:'slide'}},
  ]},{id:'pad-work',sourceId:'work',title:'Other',widgets:[]}];
  await load(page, '/panel/?device=pad', {phones:[{id:'pad', layout:{cols:14,rows:8,pages}}]});
  await expect(page.locator('html')).toHaveCSS('--pb-cols','14');
  await expect(page.locator('html')).toHaveCSS('--pb-rows','8');
  await expect(page.locator('.w-volume')).toHaveCSS('grid-column-start','13');
  await expect(page.locator('.w-volume [role="slider"]')).toHaveAttribute('aria-orientation','horizontal');
  await expect(page.locator('.w-stocks')).toHaveCSS('grid-row-end','span 2');
  expect(await page.evaluate(async () => (await import('/panel/main.js')).gotoPageRef('work'))).toBe(1);
  await page.setViewportSize({width:834,height:1194});
  await expect.poll(() => page.locator('.grid').first().evaluate(g=>getComputedStyle(g).gridTemplateColumns.split(' ').length)).toBe(8);
});
