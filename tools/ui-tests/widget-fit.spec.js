const { test, expect } = require('@playwright/test');
const catalog = require('../../agent/PhoneBox.Agent/widgets.json');

// Cover all types with four representative layouts on every run. For the extended
// 27-layout sweep, run PHONEBOX_WIDGET_MATRIX=all npx playwright test widget-fit.spec.js
// from tools/ui-tests. Only the local demo serves data, including the calendar.
const sizes = [[360, 760], [760, 360], [1194, 834], [834, 1194]];
const scenarios = [
  [360, 760, 'min', 'white', 100],
  [760, 360, 'std', 'white', 150],
  [1194, 834, 'std', 'default', 100],
  [834, 1194, 'min', 'default', 200],
];
if (process.env.PHONEBOX_WIDGET_MATRIX === 'all') {
  scenarios.length = 0;
  for (const [w, h] of sizes) {
    scenarios.push([w, h, 'std', 'default', 100], [w, h, 'min', 'white', 100]);
    for (const scale of [150, 200]) {
      scenarios.push([w, h, 'std', 'white', scale], [w, h, 'min', 'default', scale]);
    }
  }
  scenarios.push([412, 915, 'std', 'white', 150], [1194, 834, 'full', 'white', 100], [640, 320, 'std', 'default', 100]);
}

function config(size, theme, fontScale) {
  const pages = catalog.map(d => {
    const [w, h] = size === 'min' ? [d.minW || 1, d.minH || 1] : size === 'full' ? [12, 6] : [d.w, d.h];
    const options = Object.fromEntries((d.options || []).map(o => [o.key, o.default]));
    return { id: d.type, title: d.name, widgets: [{ id: 'sample-' + d.type, type: d.type, x: 0, y: 0, w, h, options }] };
  });
  const shortcuts = ['파일', '잠금', '음악', '메시지', '검색', '일정'].map((label, i) => ({
    id: 'key' + i, cmd: 'builtin:mute', icon: ['📁', '🔒', '🎵', '💬', '🌐', '📅'][i], label,
  }));
  return {
    display: { language: 'ko', theme, idleReturnSec: 0, showSeconds: true, nightWhenUnreachable: false, appearance: { fontScale } },
    night: { enabled: false }, rules: [], pages, shortcuts,
  };
}

// A DOM geometry check, not a contrast audit or a substitute for VoiceOver/TalkBack.
// Allow a few pixels of font ink overhang. Scrollable contents can be reached by
// scrolling, and a deliberately ellipsized caption is distinct from a clipped button.
async function inspectPages(count) {
  const { goPage, mounted, setActive } = await import('/panel/main.js');
  const issues = [];
  const controls = 'a[href],button,input,textarea,select,[role=button],[role=slider],[role=tab],[tabindex="0"]';
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  await document.fonts.ready;
  for (let i = 0; i < count; i++) {
    goPage(i, true);
    setActive(true);
    await frame();
    await frame();
    const { box, w } = mounted.find(item => item.pi === i).ctx;
    const rect = box.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 || rect.x >= innerWidth || rect.y >= innerHeight) {
      issues.push([w.type, 'outside viewport']);
    }
    for (const node of [box, ...box.querySelectorAll('*')]) {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height || node.closest('[hidden]')) continue;
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const interactive = node.matches(controls);
      const flag = problem => issues.push([w.type, node.localName, node.classList[0], problem]);
      let bounds = r;
      if (interactive) {
        if (Math.min(r.width, r.height) < 24) flag('target under 24px');
        if (!node.getAttribute('aria-label') && !node.getAttribute('aria-labelledby') && !node.title
          && !node.getAttribute('alt') && !node.textContent.trim() && !node.labels?.length) flag('missing name');
      } else {
        if (node.children.length || !node.innerText?.trim()) continue;
        if (/\b(?:null|undefined|NaN)\b/.test(node.innerText)) flag('invalid text');
        if (style.textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth + 1) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        bounds = range.getBoundingClientRect();
      }
      for (let parent = interactive ? node.parentElement : node; parent && parent !== box.parentElement; parent = parent.parentElement) {
        const limit = parent.getBoundingClientRect();
        const css = getComputedStyle(parent);
        const x = Math.round(Math.max(limit.left - bounds.left, bounds.right - limit.right)) > 3;
        const y = Math.round(Math.max(limit.top - bounds.top, bounds.bottom - limit.bottom)) > 3;
        if ((x && /clip|hidden/.test(css.overflowX)) || (y && /clip|hidden/.test(css.overflowY))) {
          if (interactive) flag('clipped control');
          else if (css.textOverflow !== 'ellipsis' && css.webkitLineClamp === 'none') flag('clipped text');
          break;
        }
        if ((x && /auto|scroll/.test(css.overflowX)) || (y && /auto|scroll/.test(css.overflowY))) break;
      }
    }
  }
  return issues;
}

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
for (const [width, height, size, theme, scale] of scenarios) {
  test('all widgets fit at ' + [width, height, size, theme, scale].join(' / '), async ({ page, baseURL }) => {
    test.slow();
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin || !url.hostname ? route.continue() : route.abort();
    });
    await page.setViewportSize({ width, height });
    await page.clock.setFixedTime(new Date('2026-12-15T14:00:00+09:00'));
    await page.addInitScript(cfg => {
      // Custom HTML runs in a separate sandbox which cannot read the parent's store.
      if (window !== window.top) return;
      window.__demoOs = 'macos';
      localStorage.setItem('pb-demo-config', JSON.stringify(cfg));
    }, config(size, theme, scale));
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('/panel/');
    await expect(page.locator('#pager > .page')).toHaveCount(catalog.length);
    await page.waitForFunction(async () => !!(await import('/panel/main.js')).D.state);
    const issues = await page.evaluate(inspectPages, catalog.length);
    expect(errors).toEqual([]);
    expect(issues).toEqual([]);
  });
}
