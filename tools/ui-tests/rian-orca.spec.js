const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../../extras/orca-sessions/widget.html'), 'utf8');
const sessions = [
  {id:1,title:'Active <img src=x onerror="window.injected=true">',project:'Example',
    workspace:'main',agent:'codex',state:'working',updatedAt:1,canOpen:true,reviewPending:false},
  {id:2,title:'New completion',project:'Example',workspace:'main',agent:'claude',
    state:'done',updatedAt:2,canOpen:true,reviewPending:true,completedAt:2000,reviewId:42},
  {id:3,title:'Historical completion',project:'Archive',workspace:'main',agent:'codex',
    state:'done',updatedAt:3,canOpen:true,reviewPending:false},
  {id:4,title:'Closed new completion',project:'Example',workspace:'main',agent:'codex',
    state:'done',updatedAt:4,canOpen:false,reviewPending:true,completedAt:3000,reviewId:43},
  {id:5,title:'Unreported live terminal',project:'Tools',workspace:'main',agent:'codex',
    state:'unknown',updatedAt:0,canOpen:true,reviewPending:false},
];
async function load(page, rows = sessions) {
  await page.setContent(`<script>
    window.calls=[];
    window.phonebox={on(event, callback){window.receive=callback},
      run(id,value){window.calls.push({id,value})}};
    </script>${html}`);
  await push(page, rows, 1);
}
async function push(page, rows, at, extra = {}, navigation = {currentId:1,previousId:null,revision:1}) {
  await page.evaluate(({rows,at,extra,navigation}) => window.receive({
    'orca-sessions':{data:{schema:1,updatedAt:at,ok:true,sessions:rows,navigation}},...extra,
  }), {rows,at,extra,navigation});
}
async function opened(page, id, at = 2) {
  await page.evaluate(({id,at}) => window.receive({
    'orca-session-result':{data:{id,at,ok:true}},
  }), {id,at});
}

for (const viewport of [{width:420,height:880},{width:780,height:360},{width:1280,height:800}]) {
  test(`navigation then exact confirmation, safe rendering at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await load(page);
    await expect(page.locator('nav .tab')).toHaveCount(2);
    await expect(page.locator('#active strong')).toHaveText('3');
    await expect(page.locator('#history strong')).toHaveText('2');
    await expect(page.locator('#list .title')).toHaveText([sessions[3].title,sessions[1].title,sessions[0].title]);
    await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료됨');
    await expect(page.locator('#list img')).toHaveCount(0);
    expect(await page.evaluate(() => window.injected)).toBeUndefined();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const selector of ['#active','#refresh','#search']) {
      expect((await page.locator(selector).boundingBox()).height).toBeGreaterThanOrEqual(42);
    }
    await page.locator('[data-session-id="2"]').click();
    expect(await page.evaluate(() => window.calls)).toEqual([{id:'orca-session-select',value:2}]);
    await expect(page.locator('[data-session-id="2"]')).toHaveAttribute('aria-busy','true');
    await opened(page, 2);
    expect(await page.evaluate(() => window.calls)).toEqual([
      {id:'orca-session-select',value:2},{id:'orca-session-review',value:42},
    ]);
    await expect(page.locator('#recent')).toBeVisible();
    await expect(page.locator('#recent-title')).toContainText('Active <img');
    await expect(page.locator('#recent')).toContainText('직전 세션 열기');
    await page.evaluate(() => window.receive({'orca-review-result':{data:{id:42,at:3,ok:true}}}));
    await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료 · 최근 작업');
    await expect(page.locator('#active strong')).toHaveText('3');
    await expect(page.locator('#message')).toContainText('완료 확인됨');
    await page.locator('#view-history').click();
    await expect(page.locator('#list .title')).toHaveText([sessions[3].title,sessions[0].title,sessions[1].title]);
    await expect(page.locator('[data-session-id="2"]')).toHaveClass(/opened/);
    await page.locator('[data-session-id="2"]').click();
    expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:2});
    await opened(page, 2, 4);
    await expect(page.locator('#message')).toHaveText('Mac에서 열었습니다');
    await page.locator('#reopen').click();
    expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:1});
    await opened(page,1,5);
    await expect(page.locator('#recent-title')).toContainText('New completion');
    expect(errors).toEqual([]);
  });
}

test('failed navigation never sends a review or removes the completed card', async ({page}) => {
  await load(page);
  await page.locator('[data-session-id="2"]').click();
  await page.evaluate(() => window.receive({'orca-session-result':{data:{
    id:2,at:2,ok:false,message:'세션을 열지 못했습니다',
  }}}));
  expect(await page.evaluate(() => window.calls)).toEqual([{id:'orca-session-select',value:2}]);
  await expect(page.locator('[data-session-id="2"]')).toBeEnabled();
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료됨');
  await expect(page.locator('#footer')).toHaveClass('error');
  await expect(page.locator('#recent')).toBeHidden();
});

test('a changed completion never prevents navigation or confirms the new completion', async ({page}) => {
  await load(page);
  await page.locator('[data-session-id="2"]').click();
  const changed = sessions.map(s => s.id === 2 ? {...s,reviewId:99,completedAt:4000} : s);
  await push(page, changed, 2);
  await opened(page, 2, 3);
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-review',value:42});
  await page.evaluate(() => window.receive({'orca-review-result':{data:{id:42,at:4,ok:false}}}));
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료됨');
  await expect(page.locator('#message')).toContainText('Mac에서 열었습니다');
  await expect(page.locator('#message')).toContainText('새 완료는 유지');
});

test('an in-flight stale list cannot restore an unread badge or hide a recent reviewed session', async ({page}) => {
  await load(page);
  await page.locator('[data-session-id="2"]').click();
  await opened(page,2);
  await page.evaluate(() => window.receive({'orca-review-result':{data:{id:42,at:3,ok:true}}}));
  await push(page,sessions,4);
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료 · 최근 작업');
  await push(page,sessions.map(s => s.id === 2 ? {...s,reviewId:99,completedAt:5000} : s),5);
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료됨');
});

test('a closed completion stays visible and never offers a false navigation action', async ({page}) => {
  await load(page);
  await expect(page.locator('[data-session-id="4"]')).toBeDisabled();
  await expect(page.locator('[data-session-id="4"]')).toContainText('Mac에서 이 세션을 다시 열어주세요');
  expect(await page.evaluate(() => window.calls)).toEqual([]);
  await expect(page.locator('[data-session-id="4"] .status')).toHaveText('완료됨');
});

test('search finds titles, projects and agents and keeps navigation available in history', async ({page}) => {
  await load(page);
  await page.locator('#search').fill('Claude');
  await expect(page.locator('#list .title')).toHaveText(['New completion']);
  await page.locator('#search').fill('no such session');
  await expect(page.locator('.empty')).toContainText('검색 결과가 없습니다');
  await page.locator('#clear').click();
  await expect(page.locator('#list .session')).toHaveCount(3);
  await page.locator('#history').click();
  await page.locator('#search').fill('ARCHIVE');
  await page.locator('[data-session-id="3"]').click();
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:3});
});

test('connection loss keeps the last useful list, disables control and recovers automatically', async ({page}) => {
  await page.clock.install();
  await load(page);
  await page.evaluate(() => window.receive({'orca-sessions':{data:{updatedAt:2,ok:false,error:'Offline',sessions:[]}}}));
  await expect(page.locator('#list .session')).toHaveCount(3);
  await expect(page.locator('[data-session-id="1"]')).toBeDisabled();
  await page.clock.fastForward(2001);
  await expect(page.locator('#message')).toHaveText('Offline');
  await push(page,sessions,3);
  await expect(page.locator('[data-session-id="1"]')).toBeEnabled();
  await expect(page.locator('#message')).toHaveText('다시 연결되었습니다');
  await page.clock.fastForward(26000);
  await expect(page.locator('[data-session-id="1"]')).toBeDisabled();
});

test('a save failure reports that navigation succeeded and retains the completion', async ({page}) => {
  await load(page);
  await page.locator('[data-session-id="2"]').click();
  await opened(page,2);
  await page.evaluate(() => window.receive({'orca-review-result':{data:{
    id:42,at:3,ok:false,message:'완료 확인을 저장하지 못했습니다. 완료 표시는 유지합니다.',
  }}}));
  await expect(page.locator('#message')).toContainText('Mac에서 열었습니다');
  await expect(page.locator('#message')).toContainText('저장하지 못했습니다');
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료됨');
  await expect(page.locator('#reopen')).toBeEnabled();
});

test('slow or missing receipts unlock controls without marking a completion reviewed', async ({page}) => {
  await page.clock.install();
  await load(page);
  await page.locator('[data-session-id="2"]').click();
  await page.clock.fastForward(1600);
  await expect(page.locator('#message')).toContainText('응답을 기다리는 중');
  await page.clock.fastForward(10500);
  await expect(page.locator('[data-session-id="2"]')).toBeEnabled();
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('완료됨');
  expect(await page.evaluate(() => window.calls)).toEqual([{id:'orca-session-select',value:2}]);
});

test('unrelated receipts cannot review the selected completion', async ({page}) => {
  await load(page);
  await page.locator('[data-session-id="2"]').click();
  await opened(page,1);
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('여는 중');
  expect(await page.evaluate(() => window.calls)).toHaveLength(1);
  await opened(page,2,3);
  await page.evaluate(() => window.receive({'orca-review-result':{data:{id:43,at:4,ok:true}}}));
  await expect(page.locator('[data-session-id="2"] .status')).toHaveText('확인 중');
});

test('updates do not move cards under a finger before the click is dispatched', async ({page}) => {
  await load(page);
  const button = page.locator('[data-session-id="1"]');
  await button.dispatchEvent('pointerdown');
  await push(page,[...sessions,{...sessions[1],id:6,title:'Latest',reviewId:100,completedAt:5000}],2);
  await expect(page.locator('[data-session-id="6"]')).toHaveCount(0);
  await button.dispatchEvent('pointerup');
  await expect(page.locator('#list .title').first()).toHaveText('Latest');
});

test('previous navigation survives widget recreation and toggles between different sessions', async ({page}) => {
  await load(page);
  await push(page,sessions,2,{}, {currentId:3,previousId:1,revision:8});
  await expect(page.locator('#recent-title')).toContainText('Active <img');
  await page.locator('#reopen').click();
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:1});
  await page.evaluate(() => window.receive({'orca-session-result':{data:{id:1,at:3,ok:true,
    navigation:{currentId:1,previousId:3,revision:9},
    activity:{id:1,lastActivityAt:3,recentUntil:14400003,recentlyUsed:true},
  }}}));
  await expect(page.locator('#recent-title')).toContainText('Historical completion');
  // An older in-flight poll must not rewind the server's navigation revision.
  await push(page,sessions,4,{}, {currentId:3,previousId:1,revision:8});
  await expect(page.locator('#recent-title')).toContainText('Historical completion');
  await page.locator('#reopen').click();
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:3});
  await opened(page,3,5);
  await expect(page.locator('[data-session-id="3"] .status')).toHaveText('완료 · 최근 작업');
  await expect(page.locator('#recent-title')).toContainText('Active <img');
});

test('same-session opens and failed opens keep the previous different session', async ({page}) => {
  await load(page);
  await push(page,sessions,2,{}, {currentId:1,previousId:3,revision:2});
  await page.locator('[data-session-id="1"]').click();
  await opened(page,1,3);
  await expect(page.locator('#recent-title')).toContainText('Historical completion');
  await page.locator('[data-session-id="2"]').click();
  await page.evaluate(() => window.receive({'orca-session-result':{data:{id:2,at:4,ok:false}}}));
  await expect(page.locator('#recent-title')).toContainText('Historical completion');
  await page.locator('#reopen').click();
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:3});
});

test('recent four-hour working set stays in active with new completions first, then expires', async ({page}) => {
  await load(page);
  const recent = sessions.map(s => s.id === 3 || s.id === 5 ? {...s,recentlyUsed:true,lastActivityAt:100} : s);
  await push(page,recent,2);
  await expect(page.locator('#active strong')).toHaveText('5');
  await expect(page.locator('#history strong')).toHaveText('0');
  await expect(page.locator('#list .title')).toHaveText([
    sessions[3].title,sessions[1].title,sessions[0].title,sessions[4].title,sessions[2].title,
  ]);
  await expect(page.locator('[data-session-id="3"] .status')).toHaveText('완료 · 최근 작업');
  await expect(page.locator('[data-session-id="5"] .status')).toHaveText('최근 열었음');
  // The Mac computes the exact expiry, independent of the phone's wall clock.
  await push(page,sessions,3);
  await expect(page.locator('[data-session-id="3"]')).toHaveCount(0);
  await expect(page.locator('#active strong')).toHaveText('3');
  await page.locator('#history').click();
  await expect(page.locator('[data-session-id="3"]')).toBeEnabled();
  await expect(page.locator('[data-session-id="3"] .status')).toHaveText('완료');
});

test('closed previous session is hidden without substituting the current session', async ({page}) => {
  await load(page);
  await push(page,sessions,2,{}, {currentId:1,previousId:4,revision:3});
  await expect(page.locator('#recent')).toBeHidden();
  await push(page,sessions,3,{}, {currentId:1,previousId:1,revision:4});
  await expect(page.locator('#recent')).toBeHidden();
});

test('keyboard focus remains visible and Enter opens the previous session', async ({page}) => {
  await page.setViewportSize({width:375,height:880});
  await load(page);
  await push(page,sessions,2,{}, {currentId:1,previousId:3,revision:2});
  await page.locator('#search').focus();
  expect(await page.locator('#search').evaluate(e => getComputedStyle(e).outlineStyle)).toBe('solid');
  await page.locator('#reopen').focus();
  expect(await page.locator('#reopen').evaluate(e => getComputedStyle(e).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:3});
  await opened(page,3,3);
  await expect(page.locator('[data-session-id="3"]')).toBeVisible();
});

test('the previous-session label is clickable and its target stays stable under a finger', async ({page}) => {
  await load(page);
  await push(page,sessions,2,{}, {currentId:1,previousId:3,revision:2});
  await page.locator('#reopen .recent-label').click();
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:3});
  await opened(page,3,3);
  await page.locator('#reopen').dispatchEvent('pointerdown');
  await push(page,sessions,4,{}, {currentId:3,previousId:5,revision:4});
  await expect(page.locator('#recent-title')).toContainText('Active <img');
  await page.locator('#reopen').dispatchEvent('click');
  expect(await page.evaluate(() => window.calls.at(-1))).toEqual({id:'orca-session-select',value:1});
  await page.locator('#reopen').dispatchEvent('pointerup');
});

test('outside PhoneBox the widget has an empty state and no script error', async ({page}) => {
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.setContent(html);
  await page.locator('#refresh').click();
  await expect(page.locator('#message')).toContainText('PhoneBox에 연결한 기기');
  expect(errors).toEqual([]);
});
