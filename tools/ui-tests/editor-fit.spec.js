const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 1300, height: 850 }, reducedMotion: 'reduce' });

// Leave a single 3 × 2 opening. The normal four-column Focus gap has to shrink.
async function openEditor(page, hash = 'pages', language = 'ko') {
  const cfg = {
    display: { language, idleReturnSec: 0 }, night: { enabled: false }, rules: [], shortcuts: [],
    pages: [{ id: 'plan', title: 'Plan', widgets: [
      { type: 'clock', id: 'a', x: 0, y: 0, w: 9, h: 6, options: {} },
      { type: 'note', id: 'b', x: 9, y: 0, w: 3, h: 4, options: {} },
    ] }],
  };
  await page.addInitScript(config => {
    localStorage.setItem('pb-demo-config', JSON.stringify(config));
    localStorage.setItem('cfg', JSON.stringify(config));
  }, cfg);
  await page.goto('/settings/#' + hash);
  await expect(page.locator('#' + hash)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

test('find a widget that fits, add it, see the actual footprint and recover from a full page', async ({ page }) => {
  await openEditor(page);
  const search = page.locator('#palSearch'), fit = page.locator('#palFit');
  const gap = page.locator('#palette [data-widget="focus-gap"]');
  await search.fill('틈새 집중');
  await expect(gap).toHaveAttribute('data-fit', 'true');
  await expect(gap.locator('.fit-hint')).toContainText('3×2');
  await fit.check();
  await expect(page.locator('#palette [data-fit="false"]')).toHaveCount(0);
  await gap.click();
  await expect(page.locator('#canvas .wb.sel')).toHaveAttribute('data-size', '3×2');
  await expect(page.locator('#selectionBar')).toContainText('틈새 집중');
  await expect(page.locator('#inspector :focus')).toHaveCount(1);
  await expect(page.locator('#palette .pal-empty')).toBeVisible();
  await page.locator('#palette .pal-empty button').click();
  await expect(fit).not.toBeChecked();
  await expect(search).toHaveValue('틈새 집중');
  await expect(gap).toHaveAttribute('data-fit', 'false');
  await expect(gap).toContainText('공간 부족');
  await gap.click();
  await expect(page.locator('#toast.err')).toBeVisible();
  await expect(page.locator('#canvas .wb')).toHaveCount(3);
  await expect(page.locator('#save')).toBeEnabled();
});

test('selection shortcuts reach the inspector and repeat navigation without changing the page', async ({ page }) => {
  await openEditor(page);
  const cell = page.locator('#canvas .wb').last();
  await cell.focus();
  await expect(cell).toBeFocused();
  await expect(page.locator('.layout')).toHaveCSS('transition-duration', '0s');
  await page.keyboard.press('Enter');
  await expect(cell).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#inspector :focus')).toHaveCount(1);
  await page.locator('#selectionBar .edit-selection').click();
  await expect(page.locator('#inspector :focus')).toHaveCount(1);
  await page.keyboard.press('Control+k');
  await expect(page.locator('#idxFilter')).toBeFocused();
  await page.locator('#idxFilter').fill('단축키');
  await expect(page.locator('#idxMatchCount')).toContainText('결과');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#idxList a:focus')).toHaveCount(1);
  await page.keyboard.press('Meta+k');
  await page.keyboard.press('Escape');
  await expect(page.locator('#idxFilter')).toHaveValue('');
  await expect(page.locator('#idxMatchCount')).toBeEmpty();
  await expect(page.locator('#save')).toBeDisabled();
});

test('a preview can change size or rotate with or without a connected device, without saving it', async ({ page }) => {
  await openEditor(page);
  await page.locator('#stageSeg [data-v="live"]').click();
  const select = page.locator('#stage .preview-device'), frame = page.locator('#previewBox iframe');
  await expect(select).toBeVisible();
  const size = async (w, h) => {
    await expect(frame).toHaveCSS('width', w + 'px');
    await expect(frame).toHaveCSS('height', h + 'px');
  };
  await select.selectOption('size:small');
  await size(640, 320);
  await select.selectOption('size:phone');
  await size(760, 360);
  await select.selectOption('size:tablet');
  await size(1194, 834);
  await page.locator('#screenSeg [data-screen="upright"]').click();
  await size(834, 1194);
  await page.evaluate(async () => {
    const original = window.fetch;
    window.fetch = (url, init) => url === '/api/phones' ? Promise.resolve(new Response(JSON.stringify([
      { id: 'actual', lastSeen: Date.now(), model: 'Panel', viewport: { width: 884, height: 412 } },
    ]))) : original(url, init);
    await loadPhones(false);
  });
  await expect(select).toHaveValue('size:tablet');
  await size(834, 1194);
  await select.selectOption('actual');
  await size(412, 884);
  await page.locator('#screenSeg [data-screen="phone"]').click();
  await size(884, 412);
  await expect(page.locator('#save')).toBeDisabled();
});

test('invalid JSON locates the edit without echoing private content or saving it', async ({ page }) => {
  await openEditor(page, 'advanced', 'en');
  const json = page.locator('#json'), value = '{\n  "private": "secret",\n  "color": ]\n}';
  await json.fill(value);
  await page.locator('#applyJson').click();
  await expect(json).toHaveAttribute('aria-invalid', 'true');
  await expect(json).toBeFocused();
  await expect(page.locator('#jsonErr')).toHaveText('Invalid settings JSON.');
  await expect(page.locator('#jsonLocation')).toHaveText('Line 3, column 12');
  expect(await json.evaluate(el => el.selectionStart)).toBe(value.indexOf(']'));
  await expect(page.locator('#save')).toBeDisabled();
  await json.fill('{}');
  await expect(page.locator('#jsonErr')).toBeEmpty();
  await expect(page.locator('#jsonLocation')).toBeEmpty();
  await expect(json).not.toHaveAttribute('aria-invalid', 'true');
});

test('a denied clipboard selects the public example and never reports success', async ({ page }) => {
  await openEditor(page, 'webhooks', 'en');
  const example = page.locator('#whExamples .ex').first();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async text => {
      if (window.allowCopy) window.lastCopy = text;
      else throw new Error('no access');
    } },
  }));
  const value = await example.locator('code').textContent();
  await example.locator('button').click();
  await expect(page.locator('#toast.err')).toContainText('Clipboard unavailable');
  expect(await page.evaluate(() => window.getSelection().toString())).toBe(value);
  await page.evaluate(() => { window.allowCopy = true; });
  await example.locator('button').click();
  await expect(page.locator('#toast')).toHaveAttribute('role', 'status');
  expect(await page.evaluate(() => window.lastCopy)).toBe(value);
});

test('pairing keeps keyboard focus, expires offline, renews and clears the code on close', async ({ page }) => {
  await page.clock.install();
  await openEditor(page, 'general');
  await page.evaluate(() => {
    const real = window.fetch;
    window.__starts = window.__polls = 0;
    window.__cancel = [];
    window.fetch = async (url, opts) => {
      if (url === '/api/pair/start') {
        const payload = await (await real(url, opts)).json();
        const attempt = ++window.__starts;
        return Response.json({ ...payload, attempt, check: 'TEST 000' + attempt, expiresAt: Date.now() + 10000 });
      }
      if (url === '/api/pair/status') {
        window.__polls++;
        return new Promise(() => {});
      }
      if (String(url).startsWith('/api/pair/cancel')) window.__cancel.push(url);
      return real(url, opts);
    };
  });
  const trigger = page.locator('#lanPair'), dialog = page.locator('#modal .modal-box');
  await trigger.click();
  await expect(dialog).toHaveAccessibleName('DEMO-PC에 기기 연결');
  await expect(dialog).toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(dialog).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#modalClose')).toBeFocused();
  await page.keyboard.press('Tab');
  const copy = dialog.getByRole('button', { name: '페어링 링크 복사' });
  await expect(copy).toBeFocused();
  await page.clock.fastForward(11000);
  await expect(dialog.locator('.pair-main img')).toBeHidden();
  await expect(copy).toBeHidden();
  await expect(dialog.locator('.pair-time')).toHaveText(/만료/);
  expect(await page.evaluate(() => window.__polls)).toBe(1);
  const renew = dialog.getByRole('button', { name: '새 코드 받기' });
  await expect(renew).toBeFocused();
  await renew.click();
  await expect(dialog.locator('.pair-code')).toHaveText('TEST 0002');
  await expect(copy).toBeVisible();
  await page.setViewportSize({ width: 320, height: 600 });
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.locator('#modalBody')).toBeEmpty();
  expect(await page.evaluate(() => window.__cancel)).toEqual(['/api/pair/cancel?attempt=1', '/api/pair/cancel?attempt=2']);
});

test('an interrupted first load leaves no editable defaults and retry reads a complete layout', async ({ page }) => {
  await page.addInitScript(() => {
    // The browser demo provides the API in window.fetch. Interrupt its first settings response only.
    let original = window.fetch.bind(window), first = true;
    const wrap = fn => async (url, init) => {
      if (first && url === '/api/settings') {
        first = false;
        return new Response('temporary error', { status: 503 });
      }
      return fn(url, init);
    };
    Object.defineProperty(window, 'fetch', {
      configurable: true, get() { return original; }, set(fn) { original = wrap(fn); },
    });
  });
  await page.goto('/settings/#pages');
  const retry = page.locator('#startupRetry');
  await expect(retry).toBeVisible();
  await expect(page.locator('#startup')).toContainText(/Could not load settings/);
  await expect(page.locator('#pageEditor')).toBeHidden();
  await expect(page.locator('#hdr')).toBeHidden();
  await page.keyboard.press('Control+s');
  expect(await page.evaluate(() => document.querySelector('#save').disabled)).toBe(true);
  await retry.click();
  await expect(page.locator('#startup')).toBeHidden();
  await expect(page.locator('#hdr')).toBeVisible();
  await expect(page.locator('#canvas .wb').first()).toBeVisible();
  await expect(page.locator('#save')).toBeDisabled();
});


test('Korean widget search handles spaces, aliases and setup links without losing the pending layout', async ({ page }) => {
  await page.addInitScript(() => { window.__demoOs = 'macos'; });
  await openEditor(page);
  const search = page.locator('#palSearch');
  for (const [q, type] of [['화면잠금', 'screen-lock'], ['종목 검색', 'stocks'], ['포모도로', 'pomodoro'],
    ['오르카', 'orca-sessions'], ['gap focus', 'focus-gap'], ['주식시세', 'stocks'], ['구역제목', 'label']]) {
    await search.fill(q);
    await expect(page.locator('#palette .pal').first()).toHaveAttribute('data-widget', type);
  }
  await search.fill('discord chat');
  await expect(page.locator('[data-widget="discord-chat"] .requirement')).toHaveText('설정 필요 · Discord');
  await search.fill('Computer time');
  await expect(page.locator('[data-widget="computer-time"] .requirement')).toHaveText('Windows 전용');
  await search.fill('틈새집중');
  await page.locator('#palette [data-widget="focus-gap"]').click();
  const setting = page.locator('#inspector .widget-setting-link');
  await expect(setting).toHaveText('설정 › 캘린더 연동');
  await setting.click();
  await expect(page.locator('.card[data-slug="calendars"]')).toBeFocused();
  await expect(page.locator('#save')).toBeEnabled();
  await page.goBack();
  await expect(page.locator('#selectionBar')).toContainText('틈새 집중');
  await expect(page.locator('#canvas .wb')).toHaveCount(3);
  await expect(search).toHaveValue('틈새집중');
  await expect(page.locator('#save')).toBeEnabled();
});

test('Mac lock clock warns only if the Android screen will also turn off', async ({ page }) => {
  await page.addInitScript(() => { window.__demoOs = 'macos'; });
  await openEditor(page);
  const filter = page.locator('#idxFilter');
  await filter.fill('화면잠금');
  await page.locator('#idxList a[data-slug="display"]').click();
  const warning = page.locator('#lockClockSleep');
  await expect(warning).toBeHidden();
  await page.locator('#idxList a[data-slug="kiosk"]').click();
  const follow = page.locator('[data-bind="display.followComputerLock"]');
  await follow.check();
  await page.locator('#idxList a[data-slug="display"]').click();
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('잠금 시계');
  await warning.click();
  await expect(follow).toBeChecked();
  await follow.uncheck();
  await page.locator('#idxList a[data-slug="display"]').click();
  await expect(warning).toBeHidden();
});

async function pickLayout(page, data) {
  const file = page.waitForEvent('filechooser');
  await page.locator('#pageTabs').getByRole('button', { name: '가져오기', exact:true }).click();
  await (await file).setFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
}

test('the downloadable layout preserves existing pages, fits both grids and cancels without edits', async ({ page }) => {
  const layout = require('../../docs/examples/phonebox-focus-home.json');
  await openEditor(page);
  const state = () => page.evaluate(() => JSON.stringify(cfg.pages));
  const before = await state();
  for (const close of ['Escape', 'Cancel', 'Backdrop']) {
    await pickLayout(page, layout);
    await expect(page.locator('.import-layouts')).toContainText('집중 대시보드');
    await expect(page.locator('#modalBody')).toContainText('페이지 1개 · 위젯 5개');
    if (close === 'Escape') await page.keyboard.press('Escape');
    if (close === 'Cancel') await page.locator('#modalClose').click();
    if (close === 'Backdrop') await page.locator('#modal').click({ position: {x:5,y:5} });
    await expect(page.locator('#modal')).toBeHidden();
    expect(await state()).toBe(before);
  }
  await pickLayout(page, layout);
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#replacePages').click();
  expect(await state()).toBe(before);
  await expect(page.locator('#appendPages')).toBeVisible();
  await page.locator('#appendPages').click();
  await expect(page.locator('#pageTabs .ptab')).toHaveCount(2);
  await expect(page.locator('#pageTabs .ptab.on')).toBeFocused();
  const [first, dashboard] = JSON.parse(await state());
  expect(first).toEqual(JSON.parse(before)[0]);
  expect(dashboard.upright).toBe(true);
  expect(dashboard.widgets.map(({id, ...w})=>w)).toMatchObject(layout.pages[0].widgets.map(({id, ...w})=>w));
  for (const portrait of [false,true]) {
    const used = new Set();
    for (const widget of dashboard.widgets) {
      const { x,y,w,h } = portrait ? widget.upright : widget;
      expect(x+w).toBeLessThanOrEqual(portrait ? 6 : 12);
      expect(y+h).toBeLessThanOrEqual(portrait ? 12 : 6);
      for (let row=y;row<y+h;row++) for(let col=x;col<x+w;col++) used.add(row+'-'+col);
    }
    expect(used.size).toBe(72);
  }
  expect(dashboard.widgets.find(w=>w.type==='shortcuts').options.ids).toEqual([]);
  await expect(page.locator('#save')).toBeEnabled();
});

test('page import handles empty files and reviews nested HTML and commands as plain text', async ({page}) => {
  await page.setViewportSize({width:390,height:780});
  await openEditor(page);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await pickLayout(page, null);
  await expect(page.locator('#modal')).toBeHidden();
  const code = '<h1>sample</h1>';
  const fixture = {title:'가져오기 연습',widgets:[
    null, {type:'unknown'},
    { type:'command',options:{command:'example',commandUnix:'example'} },
    { type:'stack', options:{widgets: JSON.stringify([{type:'html',options:{html:code}}])} },
  ]};
  await pickLayout(page,fixture);
  await expect(page.locator('#modalBody')).toContainText('지원하지 않는 위젯 2개');
  await expect(page.locator('.import-review input')).not.toBeChecked();
  await page.locator('.import-review summary').click();
  await expect(page.locator('.import-review pre').last()).toHaveText(code);
  await expect(page.locator('.import-review h1')).toHaveCount(0);
  expect(await page.locator('.modal-box').evaluate(box => box.scrollWidth<=box.clientWidth+1)).toBe(true);
  await page.locator('#appendPages').click();
  const [command, stack] = await page.evaluate(() => cfg.pages.at(-1).widgets);
  expect(command.options.command).toBeUndefined();
  expect(command.options.commandUnix).toBeUndefined();
  expect(JSON.parse(stack.options.widgets)[0].options.html).toBe('');
  await pickLayout(page,fixture);
  await page.locator('.import-review input').check();
  await page.locator('#appendPages').click();
  const [trusted, nested] = await page.evaluate(() => cfg.pages.at(-1).widgets);
  expect(trusted.options.command).toBe('example');
  expect(JSON.parse(nested.options.widgets)[0].options.html).toBe(code);
  expect(errors).toEqual([]);
});

test('network meters keep checked adapters and keyboard focus through an unavailable or empty list', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openEditor(page, 'general');
  const group = page.locator('#netAdapters');
  await page.evaluate(async () => {
    location.hash = '#s/data/' + document.getElementById('netAdapters').closest('.card').dataset.slug;
    const real = window.fetch;
    const samples = [
      new Response('{}', { status: 503 }), new Response('[null]'), new Response('[]'),
      new Response(JSON.stringify([{ name: 'WIFI' }, { name: 'WiFi' }, { name: 'Cable', description: 'x'.repeat(180) }])),
    ];
    cfg.ping.adapters = ['WiFi', 'USB'];
    window.fetch = (url, opts) => url === '/api/network/adapters' ? Promise.resolve(samples.shift()) : real(url, opts);
    await renderNetAdapters();
  });
  await expect(group).toBeVisible();
  await expect(group.locator('input:checked')).toHaveCount(2);
  const refresh = group.getByRole('button');
  await expect(group.getByRole('status')).toHaveText('사용할 수 없음');
  await refresh.press('Enter');
  await expect(refresh).toBeFocused();
  await expect(group.getByRole('status')).toHaveText('사용할 수 없음');
  await refresh.press('Enter');
  await expect(group.getByRole('status')).toHaveText('결과 없음');
  await expect(group.locator('input:checked')).toHaveCount(2);
  await refresh.press('Enter');
  await expect(group.locator('input')).toHaveCount(3);
  await expect(group.locator('input:checked')).toHaveCount(2);
  await expect(group.locator('input').first()).toBeFocused();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await group.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await group.getByRole('checkbox', { name: 'USB' }).uncheck();
  expect(await page.evaluate(() => cfg.ping.adapters)).toEqual(['WiFi']);
  expect(errors).toEqual([]);
});

test('a slow network adapter reply cannot overwrite a refreshed settings screen', async ({ page }) => {
  await openEditor(page, 'general');
  await page.evaluate(async () => {
    const real = window.fetch;
    let deliver;
    window.fetch = (url, opts) => url === '/api/network/adapters'
      ? new Promise(resolve => { deliver = resolve; }) : real(url, opts);
    const pending = renderNetAdapters();
    window.fetch = (url, opts) => url === '/api/network/adapters'
      ? Promise.resolve(new Response('[{"name":"Current"}]')) : real(url, opts);
    await renderNetAdapters();
    deliver(new Response('[{"name":"Stale"}]'));
    await pending;
  });
  await expect(page.locator('#netAdapters')).toContainText('Current');
  await expect(page.locator('#netAdapters')).not.toContainText('Stale');
  await expect(page.locator('#netAdapters')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#save')).toBeDisabled();
});

test('search favors the control people name and reindexes after a language change', async ({ page }) => {
  await openEditor(page);
  const search = page.locator('#palSearch'), rows = page.locator('#palette .pal');
  for (const [query, type] of [
    ['음악', 'media'], ['미디어', 'media'], ['노 래', 'media'], ['가사 노래', 'lyrics'],
    ['스포티파이', 'spotify-library'], ['재생목록 스포티파이', 'playlists'], ['블루투스', 'batteries'],
    ['AI 할당량', 'quotas'], ['ChatGPT', 'quotas'], ['코덱스 사용량', 'quotas'],
    ['앱', 'apps'], ['앱 실행', 'apps'], ['단축키', 'shortcuts'], ['카메라', 'camera'],
    ['빈시간', 'focus-gap'], ['다음 회의', 'nextup'], ['타이머', 'timer'], ['메모지', 'note'],
  ]) {
    await search.fill(query);
    await expect(rows.first(), query).toHaveAttribute('data-widget', type);
  }
  await search.fill('노래');
  await expect(rows.filter({ hasText: '가사' })).toHaveCount(1);
  await expect(page.locator('#save')).toBeDisabled();
  await search.fill('구역 제목');
  await expect(rows).toHaveCount(1);
  await page.locator('#langSel').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await search.fill('구역 제목');
  await expect(rows).toHaveCount(0); // Korean display name must not survive in the English index
  await search.fill('label');
  await expect(rows.first()).toContainText('Title');
  await page.locator('#langSel').selectOption('ko');
  await search.fill('구역 제목');
  await expect(rows.first()).toContainText('구역 제목');
});

test('page name, visibility and actions fit a narrow window at 200% zoom', async ({page}) => {
  await page.setViewportSize({width:188,height:406});
  await openEditor(page);
  await expect(page.locator('#peHead .check').first()).toBeVisible();
  expect(await page.locator('#hdr,#peHead,#peHead .check,#peHead .row').evaluateAll(nodes =>
    nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className))).toEqual([]);
  const visibility = page.locator('#peHead .check').first();
  expect((await visibility.boundingBox()).width).toBeGreaterThan(80);
  expect((await visibility.boundingBox()).height).toBeLessThan(60);
});

test('the page strip keeps its outer gutter when the settings index is on the right', async ({ page }) => {
  await openEditor(page, 'pages', 'ar');
  for (const width of [801, 900, 1024, 1194]) {
    await page.setViewportSize({ width, height: 768 });
    const strip = await page.locator('#pageTabs').boundingBox();
    expect(strip.x).toBeGreaterThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

for (const language of ['ko', 'ar']) test('new page stays reachable as the page strip scrolls · ' + language, async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(language => localStorage.setItem('pb-demo-config', JSON.stringify({
    display: { language }, rules: [], shortcuts: [],
    pages: Array.from({length: 10}, (_, i) => ({ id: 'page'+i, title: 'Workspace '+i, widgets: [] })),
  })), language);
  await page.goto('/settings/#pages');
  const add = page.locator('#pageTabs .pt-add');
  await expect(add).toHaveAccessibleName(/.+/);
  await expect(add.locator('svg')).toBeVisible();
  await expect(add).toBeInViewport({ ratio: 1 });
  const start = await add.boundingBox();
  const first = await page.locator('#pageTabs .ptab').first().boundingBox();
  expect(language === 'ar' ? start.x + start.width <= first.x : first.x + first.width <= start.x).toBeTruthy();
  expect(start.width).toBeGreaterThanOrEqual(44);
  expect(start.height).toBeGreaterThanOrEqual(44);
  await page.locator('#pageTabs .ptab').last().press('Enter');
  await expect(page.locator('#pageTabs .ptab.on')).toContainText('Workspace 9');
  await expect.poll(async () => Math.abs((await add.boundingBox()).x - start.x)).toBeLessThan(1);
  await add.click();
  await page.locator('.tpl').first().click();
  await expect(page.locator('#pageTabs .ptab')).toHaveCount(11);
  const selected = page.locator('#pageTabs .ptab.on');
  await expect(selected).toBeInViewport({ ratio: 0.95 });
  await expect.poll(async () => {
    const s = await selected.boundingBox(), a = await add.boundingBox();
    return s.x + s.width <= a.x + 1 || a.x + a.width <= s.x + 1;
  }).toBeTruthy();
  await expect.poll(async () => Math.abs((await add.boundingBox()).x - start.x)).toBeLessThan(1);
});
