const { test, expect } = require('@playwright/test');

// Exercise the real panel with synthetic session flags. Never lock the test machine.
async function open(page) {
  await page.clock.install({time:new Date('2026-02-03T12:34:00')});
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      display:{idleReturnSec:10, switchCountdownSec:3, minDwellSec:0, language:'ko'},
      pages:['home','work'].map(id=>({id,title:id,widgets:[]})),
      shortcuts:[], rules:[], night:{enabled:false}
    }));
  });
  await page.goto('/panel/');
  await expect(page.locator('#dots i')).toHaveCount(2);
  await page.clock.pauseAt(await page.evaluate(() => Date.now()+1000));
  await page.evaluate(async () => {
    const m = window.panel = await import('/panel/main.js');
    window.onAppPause(true); // pause polling so the demo cannot replace the supplied session
    m.goPage(1,true);
    window.sendSession = (locked, active=false) => m.applyState({
      ...m.D.state, ts:Date.now(), rules:[], macSession:{locked,active}
    });
  });
}

test('Mac lock supersedes the wake hold and idle countdown, unlock restores the work page', async ({page}) => {
  await open(page);
  await page.clock.runFor(11500);
  await expect(page.locator('#navCard')).toHaveClass(/\bon\b/);
  await page.evaluate(()=>window.sendSession(true));
  await expect(page.locator('#navCard')).not.toHaveClass(/\bon\b/);
  await expect(page.locator('#night')).toBeVisible();
  await expect(page.locator('#pager')).toBeHidden();
  await expect(page.locator('#nClock')).toHaveText(/12:34/);
  await page.evaluate(() => {
    window.onAndroidSensor('proximity',true);
    window.onAndroidBack();
    window.onAndroidKey('next');
    window.panel.setNight(false);
    document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    document.body.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.clock.runFor(35000);
  await expect(page.locator('#night')).toBeVisible();
  await page.evaluate(()=>window.sendSession(false));
  await expect(page.locator('#night')).toBeHidden();
  await expect(page.locator('#pager')).toBeVisible();
  await page.clock.runFor(6000);
  expect(await page.evaluate(()=>window.panel.curPage)).toBe(1);
  await expect(page.locator('#navCard')).not.toHaveClass(/\bon\b/);
});

test('Mac activity defers home, both idle starts countdown, activity cancels it', async ({page}) => {
  await open(page);
  for (let i=0;i<3;i++) {
    await page.clock.runFor(8000);
    await page.evaluate(()=>window.sendSession(false,true));
    await expect(page.locator('#navCard')).not.toHaveClass(/\bon\b/);
  }
  await page.evaluate(()=>window.sendSession(false));
  await page.clock.runFor(11500);
  await expect(page.locator('#navCard')).toHaveClass(/\bon\b/);
  await page.evaluate(()=>window.sendSession(false,true));
  await page.clock.runFor(500);
  await expect(page.locator('#navCard')).not.toHaveClass(/\bon\b/);
  await page.clock.runFor(14500);
  await expect.poll(() => page.evaluate(() => window.panel.curPage)).toBe(0);
});

test('zero idle limit still shows the lock clock, disconnect holds it until tap or unlock', async ({page}) => {
  await open(page);
  await page.evaluate(()=>{
    window.panel.pages[1].idleSec=0;
    window.sendSession(true);
    window.panel.setOnline(false);
  });
  await page.clock.runFor(15000);
  await expect(page.locator('#night')).toBeVisible();
  await page.mouse.click(200,150);
  await expect(page.locator('#night')).toBeHidden();
  await page.evaluate(()=>window.sendSession(true));
  await expect(page.locator('#night')).toBeVisible();
  await page.evaluate(()=>window.sendSession(false));
  await page.clock.runFor(16000);
  expect(await page.evaluate(()=>window.panel.curPage)).toBe(1);
});

test('unlock respects existing night and manual always-on settings', async ({page})=>{
  await open(page);
  await page.evaluate(()=>{
    window.panel.cfg.night={enabled:true,start:'00:00',end:'23:59'};
    window.sendSession(true);
    window.sendSession(false);
  });
  await expect(page.locator('#night')).toBeVisible();
  await expect(page.locator('body')).not.toHaveClass(/mac-clock/);
  await page.evaluate(()=>{
    window.panel.cfg.night.enabled=false;
    window.panel.setAod(true);
    window.sendSession(true);
    window.sendSession(false);
  });
  await expect(page.locator('#night')).toBeVisible();
  expect(await page.evaluate(()=>window.panel.aodOn)).toBe(true);
});

test('a fresh panel stays readable after 00:30 and only an enabled schedule dims it', async ({page}) => {
  await page.clock.install({time: new Date('2026-02-03T00:29:45')});
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      pages: ['home', 'work'].map(id => ({id, title: id, widgets: []})), rules: [], shortcuts: [],
      display: {keepAwake: true, idleReturnSec: 0},
    }));
  });
  await page.goto('/panel/');
  await expect(page.locator('#dots i')).toHaveCount(2);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.evaluate(async () => {
    window.panel = await import('/panel/main.js');
    window.onAppPause(true);
  });
  await page.clock.runFor(60000);
  await expect(page.locator('#night')).toBeHidden();
  expect(await page.evaluate(() => window.panel.isNight(new Date()))).toBe(false);
  await page.evaluate(() => {
    const m = window.panel;
    m.cfg.night = {enabled: true, start: '00:30', end: '07:30', brightness: 0.02};
    m.tick();
  });
  await expect(page.locator('#night')).toBeVisible();
  await page.mouse.click(200, 150);
  await expect(page.locator('#night')).toBeHidden();
  await page.clock.runFor(32000);
  await expect(page.locator('#night')).toBeVisible();
  await page.evaluate(() => {
    window.panel.cfg.night.enabled = false;
    window.panel.tick();
  });
  await expect(page.locator('#night')).toBeHidden();
  await page.clock.runFor(32000);
  await expect(page.locator('#night')).toBeHidden();
});

for (const style of ['classic', 'flip', 'minimal', 'analog']) {
  test('the ' + style + ' lock clock and date fit at 200% through rotation', async ({page}) => {
    await page.setViewportSize({width: 360, height: 760});
    await open(page);
    await page.evaluate(style => {
      window.panel.cfg.display.lockClockStyle = style;
      document.documentElement.style.zoom = 2;
      window.sendSession(true);
    }, style);
    const clock = page.locator('#nClock');
    const date = page.locator('#nDate');
    await expect(clock).toHaveAttribute('data-style', style);
    await expect(clock).toHaveText('12:34');
    await expect(date).toBeVisible();
    for (const [width, height] of [[360, 760], [760, 360], [320, 568]]) {
      await page.setViewportSize({width, height});
      await expect(clock).toBeInViewport({ratio: 1});
      await expect(date).toBeInViewport({ratio: 1});
      const box = await clock.boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual((await date.boundingBox()).y);
    }
  });
}

for (const style of ['flip','minimal','analog']) {
  test('lock clock fits and returns immediately with ' + style, async ({page}) => {
    await open(page);
    await page.evaluate(style => {
      window.panel.cfg.display.lockClockStyle = style;
      window.sendSession(true);
    }, style);
    const clock = page.locator('#nClock');
    await expect(clock).toHaveAttribute('data-style', style);
    await expect(clock).toHaveText(/12:34/);
    if (style === 'flip') {
      await page.clock.runFor(61000);
      await expect(clock.locator('.flip-card[data-old]')).toHaveAttribute('data-old','34');
      await expect(clock.locator('.flip-card').last()).toHaveText('35');
    }
    for (const [width,height] of [[320,560],[780,360],[1194,834]]) {
      await page.setViewportSize({width,height});
      const r = await clock.boundingBox();
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x+r.width).toBeLessThanOrEqual(width);
      expect(r.y+r.height).toBeLessThanOrEqual(height);
    }
    await page.evaluate(()=>window.sendSession(false));
    await expect(page.locator('#night')).toBeHidden();
  });
}
