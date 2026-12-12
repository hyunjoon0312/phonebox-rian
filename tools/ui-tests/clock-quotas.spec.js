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
    window.showUsage = providers => {
      D.quotas = providers && { providers };
      emit('quotas');
    };
  });
}
const show = (page, providers) => page.evaluate(data => window.showUsage(data), providers);

test('clock shows actual windows including zero and weekly-only Codex below the connection line', async ({ page }) => {
  await openClock(page);
  await show(page, [claude, codex]);
  await expect(page.getByRole('group', { name: '사용량', exact: true })).toBeVisible();
  const groups = page.locator('.status .qm');
  await expect(groups).toHaveText(['Claude 5시간 0% · 주간 29%', 'Codex 주간 9%']);
  await expect(page.locator('.connection-line')).not.toContainText('Claude');
  await show(page, [codex, { ...claude, limits: [weekly] }]);
  await expect(groups).toHaveText(['Codex 주간 9%', 'Claude 주간 29%']);
});

test('both readings fit in half-width landscape and portrait, including reduced CSS viewports', async ({ page }) => {
  await openClock(page);
  for (const [width, height] of [[760, 360], [360, 760], [320, 640], [380, 180], [188, 406]]) {
    await page.setViewportSize({ width, height });
    await show(page, [claude, codex]);
    await expect.poll(() => page.locator('.w-clock').evaluate(box => {
      const row = box.querySelector('.clock-quotas');
      if (!row || row.querySelectorAll('.qm').length !== 2) return false;
      const rect = row.getBoundingClientRect();
      return rect.height > 0 && rect.bottom <= box.querySelector('.clock').getBoundingClientRect().top + 1
        && row.scrollHeight <= row.clientHeight + 1 && box.scrollHeight <= box.clientHeight + 1
        && [...row.querySelectorAll('.qm, .qm-name')].every(item => item.scrollWidth <= item.clientWidth + 1);
    }), { message: 'clock at ' + width }).toBe(true);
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
