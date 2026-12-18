const { test, expect } = require('@playwright/test');

test('button feedback can be disabled and re-enabled without changing session alerts or the saved level', async ({ page }) => {
  await page.goto('/settings/#s/device/display');
  const button = page.getByLabel('Vibrate on button taps');
  const volume = page.getByLabel('Include computer volume and mute buttons');
  const strength = page.getByLabel('Button vibration strength');
  const alerts = page.locator('[data-bind="display.vibrate"]');
  await expect(button).toBeChecked();
  await expect(volume).not.toBeChecked();
  await expect(strength).toHaveValue('default');
  await strength.selectOption('medium');
  await volume.check();
  await button.press('Space');
  await expect(strength).toBeDisabled();
  await expect(volume).toBeDisabled();
  await expect(alerts).toBeChecked();
  await page.locator('#save').click();
  await expect(page.locator('#save')).toBeDisabled();
  await page.reload();
  await expect(strength).toBeDisabled();
  await button.check();
  await expect(strength).toHaveValue('medium');
  await expect(volume).toBeChecked();
  await expect(volume).toBeEnabled();
  await expect(page.locator('#finishVibrationStrength')).toHaveValue('default');
});

for (const [label, display, taps, ordinary, alert, legacy] of [
  ['default', {}, [], ['tap'], ['0,70']],
  ['off', { buttonVibration: false, volumeVibration: true }, [], [], ['0,70']],
  ['custom strength', { volumeVibration: true, buttonVibrationStrength: 'soft', vibrate: false }, ['0,14:35'], ['0,14:35'], []],
  ['older bridge', { volumeVibration: true, buttonVibrationStrength: 'strong' }, ['tap'], ['tap'], ['0,70'], true]
]) {
  test('computer volume, other buttons and session vibrations stay independent — ' + label, async ({ page }) => {
    await page.addInitScript(({ display, legacy }) => {
      const config = JSON.stringify({ display, night: { enabled: false }, shortcuts: [], pages: [
        { id: 'test', title: 'Test', widgets: [{ id: 'v', type: 'volume', x: 0, y: 0, w: 4, h: 2, options: {} },
          { id: 'm', type: 'media', x: 4, y: 0, w: 8, h: 6, options: { source: 'pc' } }] }
      ] });
      localStorage.setItem('pb-demo-config', config);
      localStorage.setItem('cfg', config);
      window.pulses = [];
      window.Android = { haptic: () => window.pulses.push('tap'), buzz: (_, pattern) => window.pulses.push(pattern) };
      if (!legacy) window.Android.buzzAtStrength = (_, pattern, strength) => window.pulses.push(pattern + ':' + strength);
    }, { display, legacy });
    await page.goto('/panel/');
    const widget = page.locator('.w-volume');
    await expect(widget).toContainText('42%');
    const read = () => page.evaluate(() => window.pulses.splice(0));
    await read();
    for (const i of [2, 1, 0]) {
      await widget.locator('button').nth(i).click();
      expect(await read()).toEqual(taps);
    }
    await page.locator('.w-media .mute').click({ timeout: 4000 });
    expect(await read()).toEqual(taps);
    await widget.getByRole('slider').press('ArrowRight');
    expect(await read()).toEqual([]);
    await page.evaluate(async () => (await import('/panel/main.js')).haptic());
    expect(await read()).toEqual(ordinary);
    await page.evaluate(async () => (await import('/panel/main.js')).buzz('0,70'));
    expect(await read()).toEqual(alert);
  });
}
