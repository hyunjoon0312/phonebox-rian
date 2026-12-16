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
  // Match HTML_PRELUDE in widgets/pc.js. WebKit's quirks mode sizes each card to the whole list.
  await page.setContent(`<!doctype html><script>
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
    for (const selector of ['#active','#refresh',viewport.width < 500 ? '#toggle-search' : '#search']) {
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
  await expect(page.locator('#footer')).toHaveClass('error');
  await push(page,sessions,3);
  await expect(page.locator('[data-session-id="1"]')).toBeEnabled();
  await expect(page.locator('#message')).toHaveText('다시 연결되었습니다');
  await expect(page.locator('#footer')).toHaveClass('quiet');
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
  await page.locator('#toggle-search').press('Enter');
  await expect(page.locator('#search')).toBeFocused();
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

test('search counts match each tab and switching to the only matches preserves the query', async ({page}) => {
  await load(page);
  await page.locator('#search').fill('archive');
  await expect(page.locator('#active strong')).toHaveText('0');
  await expect(page.locator('#history strong')).toHaveText('1');
  const jump = page.getByRole('button',{name:'지난 세션에서 1개 보기'});
  await jump.press('Enter');
  await expect(page.locator('#history')).toBeFocused();
  await expect(page.locator('#search')).toHaveValue('archive');
  await expect(page.locator('#list .title')).toHaveText(['Historical completion']);
  await page.locator('#search').fill('claude');
  await page.getByRole('button',{name:'현재·최근에서 1개 보기'}).click();
  await expect(page.locator('#list .title')).toHaveText(['New completion']);
  await page.locator('#clear').click();
  await expect(page.locator('#search')).toBeFocused();
  await expect(page.locator('#active strong')).toHaveText('3');
  await expect(page.locator('#history strong')).toHaveText('2');
  expect(await page.evaluate(() => window.calls)).toEqual([]);
});

test('keyboard selection restores focus after review and keeps new focus during a slow open', async ({page}) => {
  await load(page);
  const button = page.locator('[data-session-id="2"]');
  await expect(button).toHaveAccessibleName(/Example \/ main · claude.*완료됨.*New completion.*열면 자동 확인.*Mac에서 열기/);
  await expect(page.locator('.closed')).toHaveAccessibleName(/창 닫힘.*다시 열어주세요/);
  await button.press('Space');
  await opened(page,2);
  await page.evaluate(() => window.receive({'orca-review-result':{data:{id:42,at:3,ok:true}}}));
  await expect(button).toBeFocused();
  await expect(button).toHaveAccessibleName(/마지막 선택.*완료 · 최근 작업/);
  await page.locator('#reopen').press('Enter');
  await opened(page,1,4);
  await expect(page.locator('#reopen')).toBeFocused();
  await button.press('Enter');
  await page.locator('#search').focus();
  await opened(page,2,5);
  await expect(page.locator('#search')).toBeFocused();
});

test('loading, missing first push, cached disconnect and recovery stay distinct', async ({page}) => {
  await page.clock.install();
  await page.setContent(`<!doctype html><script>window.phonebox={on(e,fn){window.receive=fn},run(){}}</script>${html}`);
  await expect(page.locator('#live')).toHaveText('연결 중');
  await expect(page.locator('#active strong')).toBeEmpty();
  await page.locator('#search').fill('Example');
  await expect(page.locator('.empty')).toContainText('불러오고 있습니다');
  await page.clock.fastForward(8100);
  await expect(page.locator('.empty')).toContainText('Mac 연결');
  await page.locator('#refresh').press('Enter');
  await expect(page.locator('#refresh')).toHaveAttribute('aria-busy','true');
  await push(page,sessions,2);
  await expect(page.locator('#refresh')).toBeFocused();
  await expect(page.locator('#refresh')).toHaveAttribute('aria-busy','false');
  await expect(page.locator('#live')).toHaveText('연결됨');
  await page.evaluate(()=>window.receive({'orca-sessions':{data:{updatedAt:3,ok:false,error:'Offline'}}}));
  await expect(page.locator('#hint')).toContainText('마지막으로 받은 목록');
  await expect(page.locator('#message')).toHaveText('Offline');
  await expect(page.locator('#list .session')).toHaveCount(3);
  await push(page,[],4);
  await expect(page.locator('.empty')).toContainText('검색 결과가 없습니다');
  await page.locator('#clear').click();
  await expect(page.locator('.empty')).toContainText('지금 확인할 세션이 없습니다');
});

test('long titles, previous target and controls reflow in a constrained PhoneBox frame', async ({page}) => {
  const long = sessions.map(s => ({...s, title:'한글로 쓴 긴 세션 이름 '.repeat(5),project:'project-name-'.repeat(5)}));
  await load(page,long);
  await push(page,long,2,{}, {currentId:1,previousId:2,revision:2});
  await page.addStyleTag({content:'html,body{height:100%;overflow:hidden}'});
  for (const [width,height,zoom,font] of [[320,568,2,100],[375,320,1,100],[768,360,1,200],[1280,800,2,100]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(({zoom,font})=>{
      document.documentElement.style.zoom = zoom;
      document.documentElement.style.fontSize = font + '%';
    },{zoom,font});
    expect(await page.locator('.app,#list,#recent-title,.project,.title,.session').evaluateAll(nodes =>
      nodes.filter(n => n.scrollWidth > n.clientWidth+1 || (n.matches('.title,#recent-title') && n.scrollHeight > n.clientHeight+1))
        .map(n=>n.className || n.id))).toEqual([]);
    await page.locator('.session').last().focus();
    await expect(page.locator('.session').last()).toBeInViewport();
    await page.locator('#refresh').focus();
    await expect(page.locator('#refresh')).toBeInViewport();
  }
});

test('active summary counts each session once and overflow cue follows the list', async ({page}) => {
  await page.setViewportSize({width:768,height:360});
  const rows = sessions.map(s => ({...s,recentlyUsed:true, title:s.title.repeat(4)}));
  await load(page,rows);
  await expect(page.locator('#hint')).toHaveText('작업·대기 1개 · 새 완료 2개 · 최근 4시간 2개');
  await expect(page.locator('#more')).toBeVisible();
  await page.locator('#list').evaluate(el => {el.scrollTop = el.scrollHeight});
  await expect(page.locator('#more')).toBeHidden();
  await page.locator('#list').evaluate(el => {el.scrollTop = 0});
  await expect(page.locator('#more')).toBeVisible();
  await page.locator('#history').click();
  await expect(page.locator('#more')).toBeHidden();
});

test('the normal toolbar stays on one row with a previous session and leaves room for the cards', async ({page}) => {
  const rows = Array.from({length:12}, (_,i) => ({...sessions[0], id:i+1, title:'작업 목록 정리'}));
  await load(page,rows);
  await push(page,rows,2,{}, {currentId:1,previousId:2,revision:2});
  for (const [width,height,minimum] of [[700,300,6],[360,760,7],[320,568,5]]) {
    await page.setViewportSize({width,height});
    const list = await page.locator('#list').boundingBox();
    expect(list.y).toBeLessThanOrEqual(60);
    expect(list.y+list.height).toBeGreaterThanOrEqual(height-10);
    expect(await page.locator('.session').evaluateAll((nodes,bottom) =>
      nodes.filter(n => n.getBoundingClientRect().bottom <= bottom).length, list.y+list.height)).toBeGreaterThanOrEqual(minimum);
    await expect(page.locator('#reopen')).toHaveAccessibleName(/직전 세션 열기.*작업 목록 정리/);
    await expect(page.locator('#more')).toBeEmpty();
  }
});

test('wide tab labels and two-digit counts leave all five actions on one line at phone width', async ({page}) => {
  const rows = Array.from({length:24}, (_,i) => ({...sessions[i<12 ? 0 : 2], id:i+1}));
  await load(page,rows);
  await push(page,rows,2,{}, {currentId:1,previousId:2,revision:2});
  await expect(page.locator('nav strong')).toHaveText(['12','12']);
  // Exercise wider text metrics even on machines with compact system fonts.
  await page.addStyleTag({content:'.tab { letter-spacing: .08em }'});
  for (const width of [357,360,375,390]) {
    await page.setViewportSize({width,height:760});
    const actions = await page.locator('header button:visible').evaluateAll(buttons =>
      buttons.map(b => {
        const {top,width,height} = b.getBoundingClientRect();
        return {id:b.id,top,width,height,overflow:b.scrollWidth-b.clientWidth};
      }));
    expect(actions).toHaveLength(5);
    for (const b of actions) {
      const name = `${b.id} at ${width}px`;
      expect(b.top,name).toBe(actions[0].top);
      expect(b.width,name).toBeGreaterThanOrEqual(44);
      expect(b.height,name).toBeGreaterThanOrEqual(44);
      expect(b.overflow,name).toBeLessThanOrEqual(1);
    }
    expect((await page.locator('#list').boundingBox()).y).toBeLessThanOrEqual(60);
  }
});

test('compact search keeps active filters visible on rotation and resets on close', async ({page}) => {
  await page.setViewportSize({width:360,height:760});
  await load(page);
  const toggle = page.locator('#toggle-search'), input = page.locator('#search');
  await expect(input).toBeHidden();
  await toggle.click();
  await expect(input).toBeFocused();
  await expect(toggle).toHaveAccessibleName('검색 닫기');
  await input.fill('archive');
  await page.locator('#history').click();
  await expect(page.locator('#list .session')).toHaveCount(1);
  await page.setViewportSize({width:760,height:360});
  await expect(toggle).toBeHidden();
  await input.fill('tools');
  await page.setViewportSize({width:360,height:760});
  await expect(input).toBeVisible();
  await expect(input).toHaveValue('tools');
  await toggle.click();
  await expect(input).toBeHidden();
  await expect(input).toHaveValue('');
  await expect(page.locator('#list .session')).toHaveCount(2);
  await toggle.press('Enter');
  await input.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
});

test('live totals and previous-session updates leave search and clear under the same finger', async ({page}) => {
  for (const width of [320, 390, 420, 700, 1194]) {
    await page.setViewportSize({width,height:760});
    await load(page, [sessions[0]]);
    const search = page.locator('#search');
    const toggle = page.locator('#toggle-search');
    const narrow = await toggle.isVisible();
    const target = narrow ? toggle : search;
    const initial = await target.boundingBox();
    if (narrow) await toggle.click();
    await search.fill('Example');
    const clear = page.locator('#clear');
    const clearBox = await clear.boundingBox();
    const history = await page.locator('#history').boundingBox();
    const rows = Array.from({length:24}, (_,i) => ({...sessions[0],id:i+1}));
    await push(page,rows,2,{}, {currentId:1,previousId:2,revision:2});
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('Example');
    await expect(page.locator('#active strong')).toHaveText('24');
    expect(await target.boundingBox(), 'search at ' + width).toEqual(initial);
    expect(await clear.boundingBox(), 'clear at ' + width).toEqual(clearBox);
    expect(await page.locator('#history').boundingBox(), 'history at ' + width).toEqual(history);
  }
});

test('wider tab text does not move the next target as the count grows', async ({page}) => {
  await page.setViewportSize({width:420,height:760});
  await load(page, [sessions[0]]);
  // The character spacing of the tab label must not inflate the second digit.
  await page.addStyleTag({content:'.tab { letter-spacing: .08em }'});
  const history = page.locator('#history');
  const before = await history.boundingBox();
  const rows = Array.from({length:24}, (_,i) => ({...sessions[0],id:i+1}));
  await push(page, rows, 2);
  await expect(page.locator('#active strong')).toHaveText('24');
  expect(await history.boundingBox()).toEqual(before);
});

test('a lost pointer release cannot freeze updates or open a vanished session', async ({page}) => {
  await load(page);
  const row = page.locator('[data-session-id="1"]');
  await row.dispatchEvent('pointerdown');
  await push(page,[sessions[1]],2);
  await expect(row).toBeVisible();
  await row.dispatchEvent('click');
  expect(await page.evaluate(() => window.calls)).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(row).toHaveCount(0);
  await push(page,[sessions[0]],3);
  await expect(row).toBeVisible();
});

test('a magnified landscape toolbar keeps both syllables of the previous-session action together', async ({page}) => {
  await page.setViewportSize({width:760,height:360});
  await load(page, sessions);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const refresh = page.locator('#refresh');
  const before = await refresh.boundingBox();
  await push(page, sessions, 2, {}, {currentId:1,previousId:2,revision:2});
  await expect(page.locator('#reopen')).toBeVisible();
  const lines = await page.locator('.recent-label').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el.firstChild);
    return range.getClientRects().length;
  });
  expect(lines).toBe(1);
  expect(await refresh.boundingBox()).toEqual(before);
});

test('the Orca list uses the same running and input labels as the panel', async ({page}) => {
  await load(page, [sessions[0], {...sessions[0], id:20, state:'waiting', title:'Waiting for input'}]);
  await expect(page.locator('.working .status')).toHaveText('진행 중');
  await expect(page.locator('.waiting .status')).toHaveText('입력 필요');
});
