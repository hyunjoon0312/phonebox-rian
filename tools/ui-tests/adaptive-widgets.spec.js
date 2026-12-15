const { test, expect } = require('@playwright/test');

test.use({ reducedMotion: 'reduce', viewport: { width: 760, height: 360 } });

const tile = (type, options = {}, x = 0, y = 0, w = 12, h = 6) =>
  ({ type, id: type + x + y, x, y, w, h, options });

async function openPanel(page, widgets, shortcuts = [], theme = 'default') {
  await page.addInitScript(cfg => {
    localStorage.setItem('cfg', JSON.stringify(cfg));
    localStorage.setItem('pb-demo-config', JSON.stringify(cfg));
    window.__demoOs = 'macos';
  }, {
    display: { language: 'ko', idleReturnSec: 0, theme }, night: { enabled: false }, rules: [], shortcuts,
    pages: [{ id: 'demo', title: 'Demo', widgets }],
  });
  await page.goto('/panel/');
  await page.waitForFunction(async () => {
    const m = await import('/panel/main.js');
    return !!(m.online && m.D.state && m.mounted.length);
  });
}

test('the page overview has an icon and a readable label for every catalog widget', async ({ page }) => {
  await openPanel(page, [tile('clock')]);
  expect(await page.evaluate(async () => {
    const { WIDGET_ICONS, widgetLabel } = await import('/panel/main.js');
    const widgets = await (await fetch('/widgets.json')).json();
    return widgets.filter(w => !WIDGET_ICONS[w.type] || !widgetLabel(w).label?.trim() ||
      /\[object |undefined|NaN|^w\./.test(widgetLabel(w).label)).map(w => w.type);
  })).toEqual([]);
});

test('localized defaults keep the saved values, custom headings and blanks intact', async ({ page }) => {
  await openPanel(page, [tile('agenda', { title: 'Agenda' }, 0, 0, 6, 6), tile('timer', { label: 'Timer' }, 6, 0, 6, 6)]);
  await expect(page.locator('.w-agenda .w-title')).toContainText('예정된 일정');
  await expect(page.locator('.w-timer .w-title')).toHaveText('타이머');
  await expect(page.locator('.w-timer .chip-btn').first()).toContainText('분');
  expect(await page.evaluate(async () => {
    const { panelOptions, cfg } = await import('/panel/main.js');
    return [cfg.pages[0].widgets[0].options.title, ...['Agenda', 'Design review', ''].map(title =>
      panelOptions({ type: 'agenda', options: { title } }).title)];
  })).toEqual(['Agenda', '예정된 일정', 'Design review', '']);
});

test('process details recover from a failed fetch and never carry a confirmation to another app', async ({ page }) => {
  await openPanel(page, [tile('processes')]);
  await page.evaluate(() => {
    const original = window.fetch;
    window.killRequests = 0;
    window.fetch = async (url, init) => {
      if (String(url).includes('/procs/kill')) {
        window.killRequests++;
        return new Response('{}', { status: 403 });
      }
      if (window.failDetail && String(url).includes('/procs/detail')) throw new Error('Unavailable');
      return original(url, init);
    };
  });
  const proc = page.locator('.proc');
  const first = proc.filter({ hasText: 'Visual Studio Code' });
  const all = page.locator('#psAll');
  const close = page.locator('#psClose');
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(close).toBeFocused();
  await expect(page.locator('#psList .pi')).toHaveCount(9);
  await expect(all).toHaveText('9개 모두 종료');
  await all.click();
  await expect(all).toHaveClass(/armed/);
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  await proc.filter({ hasText: 'Google Chrome' }).click();
  await expect(all).toHaveText('14개 모두 종료');
  await expect(all).not.toHaveClass(/armed/);
  await all.click();
  expect(await page.evaluate(() => window.killRequests)).toBe(0);
  await page.evaluate(async () => { window.failDetail = true; await (await import('/panel/main.js')).loadSheet(); });
  await expect(all).toBeDisabled();
  await expect(page.locator('#psList .pi')).toHaveCount(0);
  await expect(page.locator('#psSub')).toHaveText('컴퓨터에 연결할 수 없음');
  const retry = page.locator('#psList button');
  await retry.focus();
  await page.evaluate(async () => (await import('/panel/main.js')).loadSheet());
  await expect(retry).toBeFocused();
  await page.evaluate(() => { window.failDetail = false; });
  await page.keyboard.press('Enter');
  await expect(close).toBeFocused();
  await expect(page.locator('#psList .pi')).toHaveCount(14);
  await expect(all).not.toHaveClass(/armed/);
  expect(await page.evaluate(() => window.killRequests)).toBe(0);
});

for (const [width, height] of [[360, 760], [760, 360], [1194, 834]]) {
  test('process details respect read-only controls, safe focus and width at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openPanel(page, [tile('processes', { allowKill: false })], [], width === 360 ? 'white' : 'default');
    const ram = page.getByRole('button', { name: 'RAM', exact: true });
    await ram.focus();
    await page.keyboard.press('Space');
    await expect(ram).toHaveAttribute('aria-pressed', 'true');
    const row = page.locator('.proc').first();
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#psList .pi').first()).toBeVisible();
    await expect(page.locator('#psAll')).toBeDisabled();
    await expect(page.locator('#psList button:enabled')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(page.locator('#psClose')).toBeFocused();
    expect(await page.locator('#pSheet, #psList, .ps-head, .pi').evaluateAll(list =>
      list.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(row).toBeFocused();
  });
}

test('shortcut colors, toggle state and touch targets survive rotation and tablet reflow', async ({ page }) => {
  const shortcuts = ['#ef4444', '#3b82f6', '#22c55e', '#fbbf24', '#805ad5', '#16a3b6'].map((color, i) =>
    ({ id: 'sc' + i, label: 'Key ' + i, color, icon: '📁', toggle: i === 0 }));
  await openPanel(page, [tile('shortcuts', { columns: 6 }, 0, 0, 7, 3)], shortcuts);
  const keys = page.locator('.w-shortcuts .key');
  await expect(keys).toHaveCount(6);
  for (const [width, height] of [[760, 360], [360, 760], [1194, 834], [834, 1194]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => keys.evaluateAll(nodes => nodes.length === 6 && nodes.every(el => {
      const r = el.getBoundingClientRect(), box = el.closest('.w').getBoundingClientRect();
      return r.width >= 40 && r.height >= 40 && r.width <= 155 && r.height <= 112 &&
        r.left >= box.left - 1 && r.right <= box.right + 1;
    }))).toBeTruthy();
    // Rotation can rebuild the grid between layout and style reads. Verify both the
    // six saved tints in order and six distinct rendered backgrounds on the same frame.
    await expect.poll(() => keys.evaluateAll(nodes => {
      const styles = nodes.map(node => getComputedStyle(node));
      return {
        colors: styles.map(style => style.getPropertyValue('--k').trim()),
        backgrounds: new Set(styles.map(style => style.backgroundImage)).size,
      };
    })).toEqual({ colors: shortcuts.map(key => key.color), backgrounds: shortcuts.length });
  }
  const observed = await page.evaluate(async () => {
    const { D } = await import('/panel/main.js');
    const { applyToggles } = await import('/panel/widgets/basic.js');
    const key = document.querySelector('.key.toggle');
    const states = [{}, { sc0: false }, { sc0: true }].map(toggles => {
      D.state.toggles = toggles;
      applyToggles(document);
      return [key.getAttribute('aria-pressed'), getComputedStyle(key, '::before').display !== 'none'];
    });
    return states;
  });
  expect(observed).toEqual([[null, false], ['false', true], ['true', true]]);
});

test('volume keys change the value, coalesce writes and disable cleanly when audio is unavailable', async ({ page }) => {
  await openPanel(page, [tile('volume')]);
  const slider = page.getByRole('slider');
  await expect(slider).toHaveAttribute('aria-disabled', 'false');
  await page.evaluate(() => {
    const original = window.fetch;
    window.volumes = [];
    window.fetch = async (url, init) => {
      if (!String(url).includes('/volume?level=')) return original(url, init);
      window.volumes.push(new URL(url, location.href).searchParams.get('level'));
      return new Response('{}');
    };
  });
  await slider.focus();
  await slider.evaluate(el => {
    for (const key of ['Home', 'PageUp', 'ArrowRight']) el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  await expect.poll(() => page.evaluate(() => window.volumes)).toEqual(['6']);
  await page.evaluate(async () => {
    const m = await import('/panel/main.js');
    window.onAppPause(true);
    m.D.state.audio = null;
    m.emit('state');
  });
  await expect(slider).toHaveAttribute('aria-disabled', 'true');
  await expect(slider).not.toHaveAttribute('aria-valuenow', /.*/);
  await expect(page.locator('.w-volume button:enabled')).toHaveCount(0);
});

for (const fontScale of [100, 150, 200]) {
  test('short usage meters keep their periods and keyboard details at ' + fontScale + '%', async ({ page }) => {
    await openPanel(page, [{ ...tile('quotas', {}, 0, 0, 5, 2), appearance: { fontScale } }]);
    const dial = page.locator('.q-dial').first();
    await expect(dial).toHaveAccessibleName(/Claude.*34%.*66%/);
    await expect(dial.locator('.q-period')).toBeVisible();
    await expect(dial.locator('.q-period')).toHaveText(/5시간/);
    await expect(page.locator('.q-period').nth(1)).toHaveText('주간');
    expect(await dial.evaluate(d => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
    await dial.press('Enter');
    await expect(page.locator('#toast')).toContainText(/Claude.*34%.*66%/);
  });
}

test('compact agenda keeps later events, the scroll offset and a localized end time', async ({ page }) => {
  await openPanel(page, [tile('agenda', {}, 0, 0, 4, 4)]);
  await page.evaluate(async () => {
    const m = await import('/panel/main.js');
    window.onAppPause(true);
    const now = Date.now();
    m.D.calendar = { updated: now, events: Array.from({length: 12}, (_, index) => ({
      title: '팀 회의 ' + index, color: '#69bbff', start: now + index*1800000 - 60000,
      end: now + (index+1)*1800000 - 60000, calendar: 'main',
    })) };
    m.emit('calendar');
  });
  const list = page.locator('.ag-list');
  await expect(list.locator('.ag-row')).toHaveCount(12);
  await expect(list.locator('.ag-row.now .ag-when')).toContainText('까지');
  await expect(list).toHaveAttribute('tabindex', '0');
  const top = await list.evaluate(async el => {
    const m = await import('/panel/main.js');
    el.scrollTop = 60;
    m.D.calendar.events[11].title = '마지막 회의';
    m.emit('calendar');
    return el.scrollTop;
  });
  expect(top).toBeGreaterThan(0);
  await expect(list.locator('.ag-row').last()).toContainText('마지막 회의');
  expect(await list.evaluate(el => el.scrollTop)).toBe(top);
  await list.locator('.ag-row').last().scrollIntoViewIfNeeded();
  await expect(list.locator('.ag-row').last()).toBeInViewport();
});

test('the example tablet dashboard keeps both AI providers readable without a weather setup', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const home = require('../../docs/examples/phonebox-focus-home.json').pages[0];
  await openPanel(page, home.widgets);
  await expect(page.locator('.w-clock')).toBeVisible();
  await expect(page.locator('.w-clock .wx')).toHaveCount(0);
  await expect(page.locator('.q-name')).toHaveText(['Claude', 'Codex']);
  const rings = page.locator('.w-quotas .q-dial svg');
  await expect(rings).toHaveCount(5);
  for (const width of await rings.evaluateAll(els => els.map(el => el.getBoundingClientRect().width))) {
    expect(width).toBeGreaterThanOrEqual(40);
  }
});

for (const fontScale of [150, 200]) {
  test('two rows of shortcut labels and usage periods fit the home dashboard at ' + fontScale + '%', async ({ page }) => {
    const home = require('../../docs/examples/phonebox-focus-home.json').pages[0];
    const shortcuts = Array.from({length:12}, (_, i) => ({
      label: '검색', id:'key'+i, icon: '🌐', iconSize: [undefined, 'm', 'l', 'max'][i % 4],
    }));
    shortcuts[11] = {label: 'Orca 목록 새로고침', id:'orca-sessions-refresh', icon:'🖥️'};
    await openPanel(page, home.widgets.map(w => ({...w, appearance:{ fontScale }})), shortcuts);
    const grid = page.locator('.w-shortcuts');
    await expect(grid.locator('.key')).toHaveCount(12);
    await expect(grid.getByRole('button', {name:'Orca 목록 새로고침'})).toBeVisible();
    for (const [width, height] of [[640,320],[760,360],[1194,834]]) {
      await page.setViewportSize({width,height});
      await expect.poll(() => grid.locator('.key').evaluateAll(keys => keys.every(k => {
        const label=k.querySelector('.k-label'), box=k.getBoundingClientRect();
        const text=label.getBoundingClientRect(), icon=k.querySelector('.k-icon').getBoundingClientRect();
        return label.scrollHeight <= label.clientHeight+1 && text.bottom <= box.bottom+1 &&
          icon.top >= box.top-1 && icon.bottom <= text.top+1 && text.height >= 15;
      }))).toBe(true);
      if (height <= 360) {
        await expect.poll(() => page.locator('.q-card').evaluateAll(cards => cards.length === 2 &&
          cards.every(el => el.scrollHeight <= el.clientHeight+1))).toBe(true);
      }
    }
  });
}

test('calendar widgets distinguish no sources, a checked empty feed and removal of the last source', async ({ page }) => {
  await openPanel(page, [
    tile('focus-gap', {}, 0, 0, 4, 3), tile('agenda', {}, 4, 0, 4, 5), tile('nextup', {}, 8, 0, 4, 3),
  ]);
  await page.waitForFunction(async () => !!(await import('/panel/main.js')).D.calendar);
  const update = async configured => page.evaluate(async checked => {
    const m = await import('/panel/main.js');
    m.D.calendar = { events: [], updated: checked ? m.agentClock() : 0, errors: [] };
    m.emit('calendar');
  }, configured);
  const gap = page.locator('.gap-layout');
  const setup = '캘린더 추가하기';
  for (const configured of [false, true, false]) {
    await update(configured);
    await expect(gap).toHaveAttribute('data-state', configured ? 'full' : 'manual');
    for (const selector of ['.w-agenda', '.w-nextup']) {
      if (configured) await expect(page.locator(selector)).not.toContainText(setup);
      else await expect(page.locator(selector)).toContainText(setup);
    }
    if (!configured) await expect(gap).toContainText('직접 시작');
  }
});
