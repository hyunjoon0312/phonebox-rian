const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../extras/orca-sessions/widget.html'), 'utf8');
const sessions = [
  { id: 1, title: 'Active <img src=x onerror="window.injected=true">', project: 'Example',
    workspace: 'main', agent: 'codex', state: 'working', updatedAt: 1, canOpen: true, reviewPending: false },
  { id: 2, title: 'New completion', project: 'Example', workspace: 'main', agent: 'claude',
    state: 'done', updatedAt: 2, canOpen: true, reviewPending: true, completedAt: 2000, reviewId: 42 },
  { id: 3, title: 'Historical completion', project: 'Example', workspace: 'main', agent: 'codex',
    state: 'done', updatedAt: 3, canOpen: true, reviewPending: false },
  { id: 4, title: 'Closed new completion', project: 'Example', workspace: 'main', agent: 'codex',
    state: 'done', updatedAt: 4, canOpen: false, reviewPending: true, completedAt: 3000, reviewId: 43 },
];

async function load(page) {
  await page.setContent(`<script>
    window.calls=[];
    window.phonebox={on(event, callback){window.receive=callback},
      run(id,value){window.calls.push({id,value})}};
    </script>${html}`);
  await page.evaluate(rows => window.receive({ 'orca-sessions': {data:{schema:1,updatedAt:1,ok:true,sessions:rows}}}), sessions);
}

for (const viewport of [{ width: 420, height: 880 }, { width: 780, height: 360 }]) {
  test(`session filtering, safe rendering and numeric actions at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await load(page);
    await expect(page.locator('#active strong')).toHaveText('1');
    await expect(page.locator('#completed strong')).toHaveText('2');
    await expect(page.locator('#history strong')).toHaveText('1');
    await expect(page.locator('#list .title')).toHaveText(sessions[0].title);
    await expect(page.locator('#list img')).toHaveCount(0);
    expect(await page.evaluate(() => window.injected)).toBeUndefined();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await page.locator('[data-session-id="1"]').click();
    expect(await page.evaluate(() => window.calls)).toEqual([{ id: 'orca-session-select', value: 1 }]);
    await expect(page.locator('[data-session-id="1"]')).toBeDisabled();
    await page.evaluate(() => window.receive({'orca-session-result':{data:{id:1,at:2,ok:true,title:'Opened'}}}));
    await expect(page.locator('#message')).toContainText('Mac에서 열었습니다');

    await page.locator('#completed').click();
    await expect(page.locator('[data-session-id="4"]')).toBeDisabled();
    await expect(page.locator('#list .review')).toHaveCount(2);
    await page.getByRole('button', {name:'New completion 완료 확인', exact:true}).click();
    expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-review',value:42});
    const reviewed = sessions.map(row => row.id === 2 ? {...row, reviewPending:false} : row);
    await page.evaluate(rows => window.receive({
      'orca-sessions':{data:{updatedAt:3,ok:true,sessions:rows}},
      'orca-review-result':{data:{id:42,at:3,ok:true}},
    }), reviewed);
    await expect(page.locator('#completed strong')).toHaveText('1');
    await page.locator('#history').click();
    await expect(page.locator('#list .session')).toHaveCount(2);
    await expect(page.locator('#list .review')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('a connection failure disables selection and reports recovery', async ({ page }) => {
  await load(page);
  await page.evaluate(rows => window.receive({'orca-sessions':{data:{updatedAt:2,ok:false,error:'Offline',sessions:rows}}}), sessions);
  await expect(page.locator('[data-session-id="1"]')).toBeDisabled();
  await expect(page.locator('#live')).toContainText('연결 확인');
  await page.evaluate(rows => window.receive({'orca-sessions':{data:{updatedAt:3,ok:true,sessions:rows}}}), sessions);
  await expect(page.locator('[data-session-id="1"]')).toBeEnabled();
});

test('outside PhoneBox the widget has an empty state and no script error', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(html);
  await page.locator('#refresh').click();
  await expect(page.locator('#message')).toContainText('PhoneBox에 연결한 기기');
  expect(errors).toEqual([]);
});
