const { test, expect } = require('@playwright/test');

// The AI sessions widget's Layout option (#1147): Grid (the default) puts as many sessions side by side as fit, List one
// per row across the widget, with room for a long title on up to two lines.
// longer than two lines at full width, so the List has to wrap it and then clamp it
const LONG = 'Refactor the settings index so every area folds and keeps its state across reloads, with the tests and the docs. '.repeat(3).trim();

async function show(page, options, viewport = { width: 780, height: 360 }) {
  await page.setViewportSize(viewport);
  await page.goto('/panel/style.css');
  await page.evaluate((options) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      night: { enabled: false }, rules: [], shortcuts: [], display: { language: 'en' },
      pages: [{ id: 'one', title: 'One', widgets: [{ id: 's', type: 'sessions', x: 0, y: 0, w: 12, h: 6, options }] }],
    }));
  }, options);
  await page.goto('/panel/');
  await expect(page.locator('.w-sessions')).toBeVisible();
  await page.evaluate(async (long) => {
    const { D, emit, agentClock } = await import('/panel/main.js');
    window.onAppPause(true); // the demo's own feed stays out of it
    const now = agentClock();
    const session = (i, title) => ({ id: 'claude:' + i, tool: 'claude', title, project: 'repo', name: 'repo', status: 'busy',
      waitingFor: null, since: now - 60_000, startedAt: now - 120_000, heartbeat: now - 5_000, recent: true, outcome: null, pid: 100 + i });
    D.work = {
      sessions: [session(1, long), session(2, 'Second'), session(3, 'Third')],
      github: { user: null, notifications: 0, reviewRequests: [], myPrs: [], error: null },
    };
    emit('work');
  }, LONG);
  await expect(page.locator('button.sess')).toHaveCount(3);
}

const rows = (page) => page.locator('button.sess').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));

test('Grid is the default: a wide widget puts several sessions on one row', async ({ page }) => {
  await show(page, {});
  const tops = await rows(page);
  expect(new Set(tops).size).toBeLessThan(tops.length); // at least two share a row
  const nm = page.locator('button.sess .nm').first();
  expect(await nm.evaluate((e) => getComputedStyle(e).whiteSpace)).toBe('nowrap');
});

test('List: one session per row across the widget, a long title on at most two lines', async ({ page }) => {
  await show(page, { layout: 'list' });
  const tops = await rows(page);
  expect(new Set(tops).size).toBe(tops.length); // every session on its own row
  const list = await page.locator('.s-list').boundingBox();
  const first = await page.locator('button.sess').first().boundingBox();
  expect(first.width).toBeGreaterThan(list.width * 0.95);
  const nm = page.locator('button.sess .nm').first();
  // two lines at most: no taller than two lines of its font, however long the title
  const { height, font } = await nm.evaluate((e) => ({ height: e.getBoundingClientRect().height, font: parseFloat(getComputedStyle(e).fontSize) }));
  expect(height).toBeLessThanOrEqual(font * 2 * 1.5);
  expect(height).toBeGreaterThan(font * 1.5); // the long title does wrap
  // more of the title shows than the grid's narrow cell allowed
  expect(await nm.evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThan(400);
});

test('a narrow widget keeps the whole button and duration inside the list', async ({ page }) => {
  await show(page, {}, { width: 188, height: 406 });
  const list = page.locator('.s-list');
  expect(await list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(list.locator('.ds').first()).toBeInViewport({ ratio: 0.99 });
  await expect(list.locator('button.sess').first()).toBeInViewport({ ratio: 0.99 });
});

test('a press survives a timer tick and opens the current session data', async ({ page }) => {
  await show(page, {});
  const title = page.locator('button.sess .nm').nth(1);
  const rect = await title.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.evaluate(async () => {
    const { D, emit } = await import('/panel/main.js');
    emit('tick');
    D.work.sessions = D.work.sessions.map((s) => s.id === 'claude:2' ? { ...s, title: 'Updated' } : s);
    emit('work');
  });
  await page.mouse.up();
  await expect(page.locator('.session-panel h2')).toHaveText('Updated');
});

test('keyboard focus follows the same session through sorting and closing details', async ({ page }) => {
  await show(page, { layout: 'list' });
  const row = page.locator('button.sess').filter({ hasText: 'Second' });
  await row.focus();
  await page.evaluate(async () => {
    const { D, emit } = await import('/panel/main.js');
    D.work.sessions = D.work.sessions.map((s) => s.id === 'claude:2' ? { ...s, since: s.since + 1000 } : s);
    emit('work');
    emit('tick');
  });
  await expect(page.locator('button.sess').first()).toContainText('Second');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.session-panel h2')).toHaveText('Second');
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
});

test('a different session in the same position cannot inherit an in-flight press', async ({ page }) => {
  await show(page, {});
  const row = page.locator('button.sess').nth(1);
  const rect = await row.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.evaluate(async () => {
    const { D, emit } = await import('/panel/main.js');
    D.work.sessions[1] = { ...D.work.sessions[1], id: 'claude:4', title: 'Replacement' };
    emit('work');
  });
  await page.mouse.up();
  await expect(row).toContainText('Replacement');
  await expect(page.locator('.session-panel')).toHaveCount(0);
  await row.click();
  await expect(page.locator('.session-panel h2')).toHaveText('Replacement');
});
