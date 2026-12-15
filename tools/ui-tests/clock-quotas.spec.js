const { test, expect } = require('@playwright/test');

const weekly = { label: 'Weekly', percent: 29 };
const session = { label: '5-hour session', percent: 0 };
const claude = { id: 'claude', name: 'Claude', limits: [weekly, session, { label: 'Weekly · Model', percent: 51 }] };
const codex = { id: 'codex', name: 'Codex', limits: [{ ...weekly, percent: 9 }] };

async function openClock(page, language = 'ko') {
  await page.goto('/panel/style.css');
  await page.evaluate(language => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      night: { enabled: false }, rules: [], shortcuts: [], display: { language, idleReturnSec: 0 },
      pages: [{ id: 'home', title: 'Home', widgets: [
        { id: 'clock', type: 'clock', w: 6, h: 4, x: 0, y: 0, options: { status: true, weather: true } },
        { id: 'media', type: 'media', w: 6, h: 4, x: 6, y: 0, options: {} },
      ] }],
    }));
  }, language);
  await page.goto('/panel/');
  await expect(page.locator('.status .dot.on')).toBeVisible();
  await page.waitForFunction(async () => !!(await import('/panel/main.js')).D.quotas);
  await page.evaluate(async () => {
    window.onAppPause(true);
    const { D, emit } = await import('/panel/main.js');
    D.state.host = 'A very long workstation name with multiple words';
    D.work = { sessions: [] }; // No pending prompt taking priority over the usage preview.
    window.showUsage = providers => {
      D.quotas = providers && { providers };
      emit('quotas');
    };
  });
}
const show = (page, providers) => page.evaluate(data => window.showUsage(data), providers);

test('the clock hides unavailable phone battery readings and keeps a real zero', async ({ page }) => {
  await page.addInitScript(() => {
    window.reading = { level: -1 };
    window.Android = { transport: () => 'wifi', battery: () => JSON.stringify(window.reading) };
  });
  await openClock(page);
  await show(page, []);
  const summary = page.locator('.clock-summary');
  await expect(summary).toBeVisible();
  await expect(summary.locator('.clock-battery')).toHaveCount(0);
  await summary.click();
  const details = page.locator('.clock-details');
  await expect(details).toBeVisible();
  for (const reading of [{}, {level: null}, {level: 101}, {level: 0}, {level: 83, plugged: true}, {level: -1}]) {
    await page.evaluate(value => { window.reading = value; window.showUsage([]); }, reading);
    for (const root of [summary, details]) {
      const level = root.locator('.clock-battery');
      if (reading.level === 0 || reading.level === 83) await expect(level).toContainText(reading.level + '%');
      else await expect(level).toHaveCount(0);
    }
  }
});

test('clock summary and its live details distinguish zero from a weekly-only reading', async ({ page }) => {
  await openClock(page);
  await show(page, [claude, codex]);
  const summary = page.locator('.clock-summary');
  await expect(summary).toHaveAccessibleName(/Claude 5시간 0% · 주간 29%.*Codex 주간 9%/);
  await expect(summary.locator('.qm-window:visible')).toHaveText(['5시간 0%', '주간 9%']);
  await summary.press('Enter');
  const dialog = page.getByRole('dialog', { name: /A very long workstation/ });
  await expect(dialog.getByRole('group', { name: '사용량', exact: true })).toBeVisible();
  const groups = dialog.locator('.qm');
  await expect(groups).toHaveText(['Claude 5시간 0% · 주간 29%', 'Codex 주간 9%']);
  await expect(page.locator('.connection-line')).not.toContainText('Claude');
  await show(page, [codex, { ...claude, limits: [weekly] }]);
  await expect(groups).toHaveText(['Codex 주간 9%', 'Claude 주간 29%']);
  await page.keyboard.press('Tab');
  await expect(dialog.locator('.session-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(summary).toBeFocused();
  await summary.click();
  await page.evaluate(async () => {
    const { D, emit } = await import('/panel/main.js');
    D.state.macSession = {locked:true};
    emit('state');
  });
  await expect(dialog).toHaveCount(0);
});

test('both readings fit in half-width landscape and portrait, including reduced CSS viewports', async ({ page }) => {
  await openClock(page);
  for (const [width, height] of [[760, 360], [360, 760], [320, 640], [380, 180], [188, 406]]) {
    await page.setViewportSize({ width, height });
    await show(page, [claude, codex]);
    const summary = page.locator('.clock-summary');
    await expect(summary).toBeVisible();
    await expect.poll(() => summary.evaluate(button => {
      const box = button.closest('.w-clock');
      const group = button.querySelector('.clock-usage');
      const top = button.getBoundingClientRect();
      const title = group.querySelector('.usage-title');
      const values = group.querySelectorAll('.qm');
      const fits = node => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1;
      // Narrow panels offer the same information through a labelled disclosure.
      return top.bottom <= box.querySelector('.clock').getBoundingClientRect().top + 1
        && fits(button) && box.scrollHeight <= box.clientHeight + 1
        && (title.offsetHeight ? fits(title) : values.length === 2
          && [...values].every(node => node.offsetHeight > 0 && fits(node) && fits(node.firstElementChild)));
    }), { message: 'clock at ' + width }).toBe(true);
    await summary.click();
    const panel = page.locator('.clock-details');
    await expect(panel.locator('.qm')).toHaveText(['Claude 5시간 0% · 주간 29%', 'Codex 주간 9%']);
    await expect(panel.locator('.qm:visible')).toHaveCount(2);
    await expect.poll(()=>panel.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await panel.locator('.session-close').click();
    await expect(panel).toHaveCount(0);
  }
});

test('missing readings never become zero, errors and recovery keep the correct provider', async ({ page }) => {
  await openClock(page);
  for (const providers of [null, [], [{ ...claude, limits: [{ ...session, percent: null }] }]]) {
    await show(page, providers);
    await expect(page.locator('.clock-quotas')).toHaveCount(0);
  }
  await show(page, [{ ...codex, error: 'No data', limits: [] }]);
  await expect(page.locator('.qm')).toHaveText('Codex —');
  await show(page, [codex]);
  await expect(page.locator('.qm')).toHaveText('Codex 주간 9%');
});

test('warnings follow each individual limit in a right-to-left clock', async ({ page }) => {
  await openClock(page, 'ar');
  await show(page, [{ ...codex, limits: [{ label: '5-hour', percent: 80 }, { ...weekly, percent: 96 }] }]);
  await expect(page.locator('.qm-value.warning')).toHaveText('80%');
  await expect(page.locator('.qm-value.critical')).toHaveText('96%');
  await expect(page.locator('.qm-value').first()).toHaveCSS('direction', 'ltr');
});
