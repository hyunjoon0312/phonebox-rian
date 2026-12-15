const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'UTC' });

async function openGap(page, language = 'ko', options = {}) {
  await page.clock.setFixedTime(new Date('2026-01-01T14:00:00Z'));
  await page.addInitScript(cfg => {
    localStorage.setItem('cfg', JSON.stringify(cfg));
    localStorage.setItem('pb-demo-config', JSON.stringify(cfg));
    window.buzzes = [];
    window.Android = { buzz: x => window.buzzes.push(x), haptic() {} };
  }, {
    display: { language, idleReturnSec: 0 }, night: { enabled: false }, rules: [], shortcuts: [],
    pages: [{ id: 'plan', title: 'Plan', widgets: [
      { id: 'pause', type: 'focus-gap', x: 0, y: 0, w: 3, h: 2, options },
    ] }],
  });
  await page.goto('/panel/');
  await page.waitForFunction(async () => {
    const m = await import('/panel/main.js');
    return !!(m.D.calendar && m.D.state && m.online);
  });
  return page.locator('.w-focus-gap');
}

async function setEvent(page, offset, error = false) {
  await page.evaluate(async ({ offset, error }) => {
    const m = await import('/panel/main.js');
    const start = m.agentClock() + offset * 60_000;
    m.D.calendar = {
      updated: m.agentClock(), errors: error ? ['Unavailable'] : [],
      events: [{ title: 'PRIVATE TITLE', start, end: start + 30 * 60_000 }],
    };
    m.emit('calendar');
  }, { offset, error });
}

test('fits the current gap, handles overlapping events, ignores all-day and expired data', async ({ page }) => {
  await openGap(page);
  const states = await page.evaluate(async () => {
    const { focusSuggestion } = await import('/panel/widgets/time.js');
    const now = Date.now(), min = 60000;
    const ev = (a, b) => ({ start: now + a * min, end: now + b * min });
    const check = (events, options, updated = now) => focusSuggestion({ events, updated }, now, options);
    return [
      check([ev(36, 45), ev(15.5, 22), ev(-3, 0), { ...ev(-4, 45), allDay: true }, null, ev(0, -1)]),
      check([ev(-2, 5), ev(0, 14), ev(1, 2)]),
      check([ev(5.5, 6)]), check([ev(6, 20)]),
      check([ev(7, 20)], { minutes: 35, buffer: 0 }),
      check([], { minutes: 500 }), check([], {}, now - 16 * min),
      focusSuggestion(null, now, { minutes: -2 }),
    ];
  });
  expect(states).toMatchObject([
    { mode: 'gap', minutes: 10 }, { mode: 'busy', until: Date.parse('2026-01-01T14:14:00Z') },
    { mode: 'soon' }, { mode: 'gap', minutes: 1 }, { mode: 'gap', minutes: 7 },
    { mode: 'full', minutes: 120 }, { mode: 'manual' }, { mode: 'manual', minutes: 1 },
  ]);
});

test('fits before a meeting, survives reload and finishes visually without storing calendar details', async ({ page }) => {
  const widget = await openGap(page);
  await setEvent(page, 20);
  await expect(widget).toContainText('다음 일정 14:20');
  await widget.getByRole('button', { name: '15분 집중 시작' }).click();
  await expect(widget.locator('.gap-amount')).toHaveText('15:00');
  await expect(widget).toContainText('14:15 종료');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('gap:'))
    .map(k => Object.keys(JSON.parse(localStorage[k]))))).toEqual([['start', 'end']]);
  await page.clock.setFixedTime(new Date('2026-01-01T14:02:00Z'));
  await page.reload();
  await expect(widget.locator('.gap-amount')).toHaveText('13:00');
  await page.clock.setFixedTime(new Date('2026-01-01T14:15:00Z'));
  await page.evaluate(async () => (await import('/panel/main.js')).emit('tick'));
  await expect(widget.locator('.gap-note')).toHaveText('집중 완료');
  await expect(widget).not.toContainText('PRIVATE TITLE');
  expect(await page.evaluate(() => window.buzzes)).toEqual([]);
  await widget.getByRole('button', { name: '추천 시간으로 돌아가기' }).click();
  await expect(widget.locator('.gap-layout')).not.toHaveAttribute('data-state', 'complete');
});

test('busy, imminent or failed feeds require a clearly labelled manual start', async ({ page }) => {
  const widget = await openGap(page, 'en', { minutes: 10 });
  for (const [offset, error, mode] of [[-2, false, 'busy'], [4, false, 'soon'], [14, true, 'manual']]) {
    await setEvent(page, offset, error);
    await expect(widget.locator('.gap-layout')).toHaveAttribute('data-state', mode);
    await expect(widget).not.toContainText('PRIVATE TITLE');
    await widget.getByRole('button', { name: 'Start 10 min manually' }).click();
    await expect(widget.locator('.gap-amount')).toHaveText('10:00');
    await widget.getByRole('button', { name: 'Finish early' }).click();
  }
  await page.reload();
  await expect(widget.locator('.gap-amount')).toHaveText('10 min');
});

test('a last-second calendar change revises the offer without starting a longer timer', async ({ page }) => {
  const widget = await openGap(page);
  await setEvent(page, 30);
  const start = widget.locator('.gap-action');
  await expect(widget.locator('.gap-amount')).toHaveText('25분');
  await page.evaluate(async () => {
    const m = await import('/panel/main.js');
    m.D.calendar.events[0].start = m.agentClock() + 12 * 60000;
    document.querySelector('.gap-action').click();
  });
  await expect(widget.locator('.gap-amount')).toHaveText('7분');
  await expect(widget.locator('.gap-layout')).toHaveAttribute('data-state', 'gap');
  await start.click();
  await setEvent(page, 60);
  await expect(widget.locator('.gap-amount')).toHaveText('7:00');
  await expect(widget).not.toContainText('PRIVATE TITLE');
  await start.click();
  await expect(widget.locator('.gap-amount')).toHaveText('25분');
});
