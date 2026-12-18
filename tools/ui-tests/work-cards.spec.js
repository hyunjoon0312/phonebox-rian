const { test, expect } = require('@playwright/test');

async function seed(page,hub=false,hubHeight=4,fontScale=100) {
  await page.goto('/panel/style.css');
  await page.evaluate(({hub,hubHeight,fontScale}) => {
    localStorage.clear();
    const tile = (type,x,y,w,h) => ({ id:type+x, type, x,y,w,h,options:{} });
    localStorage.setItem('pb-demo-config', JSON.stringify({
      display:{language:'ko',appearance:{fontScale}}, night:{enabled:false}, rules:[],
      shortcuts:['orca-session-select','orca-session-open-completed','orca-sessions-refresh'].map(id=>({id,label:id})),
      pages:[{ id:'home',title:'Home',widgets:hub ? [{...tile('orca-sessions',5,0,7,hubHeight),options:{homeAlerts:true}}] : [tile('orca-sessions',0,0,7,6),tile('work-alert',7,0,4,2),tile('orca-sessions',7,2,2,2)] },
        {id:'orca-sessions',title:'Orca',widgets:[{...tile('html',0,0,12,6),id:'orca-session-list',options:{orcaControl:true}}]}]
    }));
  }, {hub,hubHeight,fontScale});
}

test('recommended widgets, original presets and searchable archive preserve catalog identity',async({page})=>{
  await page.setViewportSize({width:1320,height:970});
  await seed(page);
  await page.goto('/settings/#pages');
  const list=page.locator('#palette');
  await expect(list.locator('.pal:visible')).toHaveCount(13);
  await expect(list.locator('[data-widget="focus-gap"]')).toBeVisible();
  await expect(list.locator('[data-widget="orca-sessions"]')).toBeVisible();
  const modes=page.locator('#paletteModes');
  const ids=[];
  for(const mode of ['library','extensions']){
    await modes.locator('[data-mode="'+mode+'"]').click();
    for (const toggle of await list.locator('[aria-expanded]').all()) await toggle.click();
    ids.push(...await list.locator('.pal').evaluateAll(rows=>rows.map(r=>r.dataset.widget)));
  }
  const catalog = require('../../agent/PhoneBox.Agent/widgets.json');
  expect(ids).toContain('focus-gap');
  expect(new Set(ids).size).toBe(catalog.length - 5); // five search-only archives
  expect(ids.length).toBe(new Set(ids).size);
  await page.locator('[data-mode="recommended"]').first().click();
  const group=list.locator('.pal-family').filter({has:page.locator('[data-widget="quotas"]')});
  await group.locator('[aria-expanded]').click();
  await expect(group.locator('[data-widget="codexbar"]')).toBeVisible();
  const query=page.locator('#palSearch');
  await query.fill('pet');
  await expect(list.locator('[data-widget="pet"]')).toBeVisible();
  await query.fill('작업 알림');
  await list.locator('[data-widget="work-alert"]').click();
  await expect(page.locator('#inspector')).toContainText('작업 알림');
  await query.fill('not-a-widget-9999');
  await expect(list.getByRole('status')).toBeVisible();
});

async function open(page,hub=false,hubHeight=4,fontScale=100) {
  await seed(page,hub,hubHeight,fontScale);
  await page.goto('/panel/');
  await expect(page.locator('.work-cards')).toHaveCount(hub ? 1 : 3);
  await page.evaluate(async()=>{
    const m=window.m=await import('/panel/main.js');
    window.onAppPause(true);
    m.setOnline(true);
    const original=window.fetch;
    window.sent=[];
    window.fetch=(url,init)=>{
      if (!String(url).includes('/run/')) return original(url,init);
      window.sent.push([url,init.method]);
      return Promise.resolve(Response.json({ok:true}));
    };
    const stamp=m.agentClock();
    m.D.work={sessions:[]};
    m.D.push={'orca-sessions':{data:{ok:true,updatedAt:stamp,sessions:[
      {id:1,title:'읽은 세션',project:'보관',state:'done'},
      {id:2,title:'새 모바일 빌드 완료',project:'PhoneBox',agent:'Codex',state:'done',reviewPending:true,reviewId:22,completedAt:stamp},
      {id:3,title:'아이패드 UI 수정 확인',project:'PhoneBox',agent:'Claude',state:'waiting'},
      {id:4,title:'단위 테스트',project:'개발',agent:'Codex',state:'working'}
    ]}}};
    m.emit('push');
  });
}
test('Orca navigation, search, single request, receipt matching and stale session protection', async({page})=>{
  await open(page);
  const full=page.locator('.w-orca-sessions').first(), rows=full.locator('.work-entry');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('새 완료');
  await full.getByText('지난 세션').click();
  await expect(rows).toHaveCount(1);
  await full.getByText('현재·최근').click();
  await full.getByRole('searchbox').fill('단위');
  await expect(rows).toHaveCount(1);
  await full.getByRole('searchbox').clear();
  await rows.first().locator('button').click();
  await expect(rows.first().locator('button')).toBeDisabled();
  expect(await page.evaluate(()=>window.sent)).toEqual([['/agent/api/run/orca-session-open-completed?value=22','POST']]);
  await page.evaluate(()=>{m.D.push['orca-session-result']={data:{at:100,ok:true,reviewId:33}};m.emit('push');});
  await expect(rows.first().locator('button')).toBeDisabled();
  await page.evaluate(()=>{m.D.push['orca-session-result']={data:{at:101,ok:false,reviewId:22}};m.emit('push');});
  await expect(rows.first()).toContainText('새 완료');
  await expect(rows.first().locator('button')).toBeEnabled();
  await page.evaluate(()=>{m.D.push['orca-sessions'].data.updatedAt-=50000;m.emit('push');});
  await expect(full).toContainText('갱신 필요');
  await expect(rows).toHaveCount(0);
});
test('elapsed time updates in place on Orca cards and the alert widget without interrupting a press',async({page})=>{
  await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
  await open(page);
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00Z'));
  await page.evaluate(()=>{
    const now=m.agentClock();
    const source=m.D.push['orca-sessions'];
    source.data={...source.data,updatedAt:now,sessions:source.data.sessions.map(s=>
      s.id===2 ? {...s,completedAt:now-59_990} : s)};
    m.emit('push');
  });
  const title='새 모바일 빌드 완료';
  const session=page.locator('.w-orca-sessions .work-entry button').filter({hasText:title}).first();
  const preview=page.locator('.w-work-alert .queue-row button').filter({hasText:title}).first();
  const handles=[];
  for (const node of [session,preview]) {
    await expect(node).toHaveAccessibleName(/방금/);
    handles.push(await node.elementHandle());
  }
  const box=await session.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.clock.fastForward(20);
  await page.evaluate(()=>m.emit('tick'));
  for (const node of handles) {
    const [connected,visible,name,tooltip]=await node.evaluate(e=>[e.isConnected,e.textContent,e.getAttribute('aria-label'),e.title]);
    expect(connected).toBe(true);
    expect(visible).toMatch(/1.+전/);
    expect(name).toMatch(/1.+전/);
    expect(tooltip).toBe(name);
  }
  await page.mouse.up();
  expect(await page.evaluate(()=>window.sent)).toEqual([['/agent/api/run/orca-session-open-completed?value=22','POST']]);
});

test('choose a specific alert, priority, dismissal, details and privacy on lock',async({page})=>{
  await open(page);
  const alert=page.locator('.w-work-alert');
  await page.evaluate(()=>{m.D.work.sessions=[{id:'a',tool:'codex',title:'웹 테스트',status:'failed',since:m.agentClock()}];m.emit('work');});
  await expect(alert).toContainText('입력 필요');
  await alert.locator('[aria-haspopup=dialog]').click();
  const dialog = page.getByRole('dialog',{name:'작업 알림'});
  await dialog.getByRole('button',{name:/^이 알림만 지우기 · 아이패드/}).click();
  await expect(dialog).toContainText('작업 실패');
  await dialog.getByText('웹 테스트').click();
  await expect(page.locator('.session-panel')).toContainText('웹 테스트');
  await page.evaluate(()=>{m.D.state={...m.D.state,macSession:{locked:true}};m.emit('state');});
  await expect(page.locator('.session-panel')).toHaveCount(0);
  await expect(alert).toContainText('화면 잠김');
  await expect(page.locator('.work-entry')).toHaveCount(0);
});

for(const [width,height] of [[780,360],[1194,834],[390,844]]) test('layout fits at '+width, async({page})=>{
  await page.setViewportSize({width,height});
  await open(page);
  await expect(page.locator('#ptitle')).not.toHaveClass(/\bon\b/);
  await expect(page.locator('.work-cards.compact').last()).toContainText('새 완료');
  for(const theme of ['default','white']){
    await page.evaluate(theme=>document.body.dataset.theme=theme,theme);
    if(process.env.PB_SHOTS)await page.screenshot({path:process.env.PB_SHOTS+'/'+theme+width+'.png'});
    expect(await page.locator('.work-cards').evaluateAll(els=>els.every(b=>b.scrollWidth<=b.clientWidth+1))).toBe(true);
  }
});

test('work alerts distinguish a clear inbox from stale, offline and locked states', async ({page}) => {
  await open(page);
  const alert = page.locator('.w-work-alert');
  await expect(alert.locator('[data-icon="message-square"]')).toBeVisible();
  await alert.locator('[aria-haspopup=dialog]').click();
  await page.getByRole('button',{name:/^이 알림만 지우기 · 아이패드/}).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(alert.locator('[data-icon="circle-check"]')).toBeVisible();
  await expect(alert.locator('button').first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(alert.locator('[data-icon="hourglass"]')).toBeVisible();
  expect(await page.evaluate(() => window.sent)).toHaveLength(1);
  await page.evaluate(() => {
    m.D.push['orca-session-result'] = {data:{at:100,ok:true,reviewId:22,reviewed:true}};
    m.D.push['orca-sessions'].data = {ok:true,updatedAt:m.agentClock(),sessions:[]};
    m.emit('push');
  });
  await expect(alert.getByRole('status')).toContainText('확인할 알림 없음');
  await expect(alert.locator('[data-icon="check"]')).toBeVisible();
  await page.evaluate(() => { m.D.push['orca-sessions'].data.updatedAt-=50000; m.emit('push'); });
  await expect(alert.locator('[data-icon="warn"]')).toBeVisible();
  await expect(alert.locator('[data-icon="check"]')).toHaveCount(0);
  await page.evaluate(() => { m.setOnline(false); m.emit('state'); });
  await expect(alert.locator('[data-icon="signal"]')).toBeVisible();
  await page.evaluate(() => { m.D.state.macSession={locked:true}; m.emit('state'); });
  await expect(alert.locator('[data-icon="lock"]')).toBeVisible();
  await expect(alert.getByRole('button')).toHaveCount(0);
});

test('long work titles keep the dismiss target and project readable on phone and tablet', async ({page}) => {
  await open(page);
  const alert = page.locator('.w-work-alert');
  await page.evaluate(() => {
    const data = m.D.push['orca-sessions'].data;
    m.D.push['orca-sessions'].data = {...data,sessions:data.sessions.filter(s=>s.id===3).map(s=>({...s,title:'긴 작업 이름과 파일 이름 '.repeat(10)}))};
    m.emit('push');
  });
  for (const [width,height] of [[112,104],[240,105],[384,264]]) {
    await alert.evaluate((el,[w,h])=>{el.style.width=w+'px'; el.style.height=h+'px';},[width,height]);
    const close = alert.getByLabel('이 알림만 지우기');
    const rect = await close.boundingBox();
    expect(rect.width).toBeGreaterThanOrEqual(44);
    expect(rect.height).toBeGreaterThanOrEqual(44);
    expect(await alert.locator('.work-rows').evaluate(el=>el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await expect(alert.getByRole('button').first()).toHaveAccessibleName(/긴 작업 이름.*PhoneBox/);
    if (width>200) await expect(alert.locator('.work-meta')).toBeVisible();
  }
});

test('choose the second preview without dismissing the first and wait for a verified review', async ({page}) => {
  await open(page);
  const alert = page.locator('.w-work-alert');
  const rows = alert.locator('.queue-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('입력 필요');
  await rows.nth(1).getByRole('button').click();
  await expect(rows.first().getByRole('button')).toBeDisabled();
  expect(await page.evaluate(()=>window.sent)).toEqual([['/agent/api/run/orca-session-open-completed?value=22','POST']]);
  await page.evaluate(()=>{m.D.push['orca-session-result']={data:{at:1,ok:true,reviewed:false,reviewId:22}};m.emit('push');});
  await expect(rows.nth(1).getByRole('button')).toBeEnabled();
  await alert.locator('.queue-bar').click();
  const dialog = page.locator('.queue-dialog');
  await dialog.getByText('새 모바일 빌드 완료').click();
  await page.evaluate(()=>{m.D.push['orca-session-result']={data:{at:2,ok:false,reviewId:22}};m.emit('push');});
  await expect(dialog).toBeVisible();
  await dialog.getByText('새 모바일 빌드 완료').click();
  await page.evaluate(()=>{m.D.push['orca-session-result']={data:{at:3,ok:true,reviewed:true,reviewId:22}};m.emit('push');});
  await expect(dialog).toHaveCount(0);
  await expect(alert.locator('.work-entry')).toContainText('아이패드 UI 수정 확인');
  await expect(alert).not.toContainText('새 모바일 빌드 완료');
});

test('small alert summary, live filters, local bulk clear, undo and lock', async ({page}) => {
  await open(page);
  const alert = page.locator('.w-work-alert');
  await alert.evaluate(el=>{el.style.width='112px'; el.style.height='104px';});
  await page.evaluate(()=>{
    m.D.work.github={myPrs:[{repo:'test/mobile',number:33,ci:'FAILURE',title:'빌드 확인'}]};
    m.emit('work');
  });
  const summary = alert.locator('.queue-summary');
  await expect(summary).toHaveAccessibleName(/입력 필요 1 · 작업 실패 1 · 새 완료 1/);
  await summary.click();
  const dialog = page.locator('.queue-dialog');
  await dialog.getByRole('button',{name:'실패 1'}).click();
  await expect(dialog.locator('.queue-row')).toHaveCount(1);
  await expect(dialog.locator('.queue-row')).toContainText('빌드 확인');
  await dialog.getByRole('button',{name:'입력 필요 1'}).click();
  await expect(dialog.locator('.queue-row')).toContainText('아이패드 UI 수정 확인');
  await dialog.getByRole('button',{name:'완료 1'}).click();
  await page.evaluate(()=>{
    m.D.work.sessions=[{id:'a',tool:'codex',title:'테스트 끝',status:'completed',since:m.agentClock()-120000}];
    m.emit('work');
  });
  await expect(dialog.locator('.queue-row')).toHaveCount(2);
  await expect(dialog).toContainText('2분 전');
  await dialog.getByRole('button',{name:'완료 정리 2'}).click();
  await expect(dialog.getByRole('status')).toBeVisible();
  await dialog.getByRole('button',{name:'전체 2'}).click();
  await expect(dialog.locator('.queue-row')).toHaveCount(2);
  await dialog.getByRole('button',{name:'되돌리기'}).click();
  await expect(dialog.locator('.queue-row')).toHaveCount(4);
  await dialog.getByRole('button',{name:'알림 목록 닫기'}).click();
  await expect(summary).toBeFocused();
  await summary.click();
  await page.evaluate(()=>{m.D.state={...m.D.state,macSession:{locked:true}};m.emit('state');});
  await expect(dialog).toHaveCount(0);
  await expect(alert).toContainText('화면 잠김');
  expect(await page.evaluate(()=>window.sent)).toEqual([]);
});

test('Orca page order, workspace search, previous session and lock redaction', async ({page}) => {
  await open(page);
  const full = page.locator('.w-orca-sessions').first();
  await page.evaluate(()=>{
    const data=m.D.push['orca-sessions'].data;
    m.D.push['orca-sessions'].data={...data,navigation:{currentId:2,previousId:4},
      sessions:data.sessions.map(s=>s.id===1?{...s,workspace:'feature-ios'}:s)};
    m.emit('push');
  });
  await expect(full.locator('[aria-current=true]')).toContainText('마지막 선택');
  await expect(full.locator('.work-entry').first()).toContainText('새 모바일 빌드 완료');
  await full.getByRole('searchbox').fill('feature-ios');
  await full.getByRole('button',{name:'지난 세션에서 1개 보기'}).click();
  await expect(full.locator('.work-entry .work-meta')).toHaveText('보관');
  await expect(full.locator('.work-entry .orca-context')).toHaveText('feature-ios');
  await expect(full.locator('.work-entry button')).toHaveAccessibleName(/보관 \/ feature-ios/);
  await full.getByRole('button',{name:/직전 세션 열기.*단위 테스트/}).click();
  expect(await page.evaluate(()=>window.sent)).toEqual([['/agent/api/run/orca-session-select?value=4','POST']]);
  await page.evaluate(()=>{m.D.state={...m.D.state,macSession:{locked:true}};m.emit('state');});
  await expect(full.locator('.work-entry')).toHaveCount(0);
  await expect(full.getByRole('searchbox')).toHaveValue('');
  await expect(full.locator('.orca-previous')).toBeHidden();
  await expect(full.locator('.orca-page')).toBeHidden();
});

test('compact Orca header opens the configured page without sending a command', async ({page}) => {
  await open(page);
  await page.locator('.w-orca-sessions').last().getByRole('button',{name:'Orca 세션 전체 보기'}).click();
  await expect.poll(()=>page.evaluate(()=>m.curPage)).toBe(1);
  expect(await page.evaluate(()=>window.sent)).toEqual([]);
});

test('Orca header counts active states beyond the visible cards and clears on lock', async ({page}) => {
  await open(page);
  const tile = page.locator('.w-orca-sessions').last();
  const header = tile.locator('.orca-page');
  const counts = header.locator('.orca-count');
  await expect(header).toHaveAccessibleName('Orca 세션 전체 보기 · 입력 필요 1 · 진행 중 1 · 새 완료 1');
  await expect(counts).toHaveText(['입력1', '진행1', '새 완료1']);
  await expect(tile.locator('.work-entry')).toHaveCount(1);
  expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  // Change only a hidden card while keeping both the visible card and session totals fixed.
  await page.evaluate(() => {
    const feed = m.D.push['orca-sessions'];
    feed.data = {...feed.data, sessions:feed.data.sessions.map(s => s.id === 4 ? {...s, state:'blocked'} : s)};
    m.emit('push');
  });
  await expect(counts).toHaveText(['입력2', '새 완료1']);
  await page.evaluate(() => {
    m.D.push['orca-sessions'].data = {ok:true, updatedAt:m.agentClock(),
      sessions:Array.from({length:8}, (_, i) => ({id:i+1, state:i<2?'working':'done'}))};
    m.emit('push');
  });
  await expect(counts).toHaveText(['진행 중2']);
  await expect(header).toHaveAccessibleName('Orca 세션 전체 보기 · 진행 중 2');
  await page.evaluate(() => { m.D.state.macSession = {locked:true}; m.emit('state'); });
  await expect(header).toBeHidden();
  await expect(counts).toHaveCount(0);
  await expect(header).toHaveAttribute('aria-label','Orca 세션 전체 보기');
});

test('Orca header omits read, recent and closed sessions and expires stale counts', async ({page}) => {
  await open(page);
  const header = page.locator('.w-orca-sessions').last().locator('.orca-page');
  const counts = header.locator('.orca-count');
  await page.evaluate(() => {
    m.D.push['orca-sessions'].data = {ok:true,updatedAt:m.agentClock(),sessions:[
      {id:1,state:'done'}, {id:2,state:'done',recentlyUsed:true}, {id:3,state:'working',canOpen:false}
    ]};
    m.emit('push');
  });
  await expect(header).toHaveText('Orca 세션');
  await page.evaluate(() => {
    const feed=m.D.push['orca-sessions'];
    feed.data={...feed.data,sessions:[{id:1,state:'done',reviewPending:true,reviewId:2}]};
    m.emit('push');
  });
  await expect(counts).toHaveText(['새 완료1']);
  await page.evaluate(() => { m.D.push['orca-sessions'].data.updatedAt-=50000; m.emit('push'); });
  await expect(counts).toHaveCount(0);
  await expect(header).toHaveAccessibleName('Orca 세션 전체 보기');
});

for (const [width,height] of [[760,360],[1194,834],[375,812]]) {
  test('combined home panel separates inbox actions from the session list at '+width, async ({page}) => {
    await page.setViewportSize({width,height});
    await open(page,true);
    const hub=page.locator('.orca-hub'), bell=hub.locator('.orca-bell');
    await expect(page.locator('.work-notice,.work-tools')).toHaveCount(0);
    await expect(hub.locator('.work-entry strong')).toHaveText(['아이패드 UI 수정 확인','새 모바일 빌드 완료','단위 테스트']);
    await expect(bell.locator('b')).toHaveText('2');
    await page.evaluate(()=>{
      m.D.work={sessions:[{id:'failed',tool:'codex',title:'빌드 오류',status:'failed',since:m.agentClock()}]};
      m.emit('work');
    });
    await expect(bell.locator('b')).toHaveText('3');
    await expect(hub.locator('.work-entry')).toHaveCount(3);
    expect(await hub.evaluate(h=>[h,...h.querySelectorAll('.orca-hub-head,.orca-page,.work-rows')].every(b=>b.scrollWidth<=b.clientWidth+1))).toBe(true);
    await bell.click();
    const dialog=page.locator('.queue-dialog');
    await expect(dialog.locator('.queue-row')).toHaveCount(3);
    await dialog.getByRole('button',{name:'실패 1'}).click();
    await expect(dialog.locator('.queue-row')).toHaveText([/빌드 오류/]);
    await dialog.locator('.queue-row button').last().click();
    await expect(bell.locator('b')).toHaveText('2');
    await page.keyboard.press('Escape');
    await expect(bell).toBeFocused();
    await hub.locator('.orca-page').click();
    await expect.poll(()=>page.evaluate(()=>m.curPage)).toBe(1);
    expect(await page.evaluate(()=>window.sent)).toEqual([]);
  });
}

test('the home list stays in place on reconnect without showing offline or locked sessions', async ({ page }) => {
  await page.setViewportSize({width:760, height:360});
  await open(page, true);
  const hub = page.locator('.orca-hub');
  const header = hub.locator('.orca-page');
  const rows = hub.locator('.work-rows');
  const bell = hub.locator('.orca-bell');
  await expect(header).toBeEnabled();
  await expect(rows.locator('.work-entry')).toHaveCount(3);
  const before = await rows.boundingBox();
  await page.evaluate(() => m.setOnline(false));
  await expect(header).toBeVisible();
  await expect(header).toBeDisabled();
  await expect(header).toHaveText('Orca 세션');
  await expect(bell).toBeHidden();
  await expect(hub.locator('.orca-count, .work-entry')).toHaveCount(0);
  expect(await rows.boundingBox()).toEqual(before);
  await page.evaluate(() => {
    // Reconnecting fetches a new snapshot. The demo's default /push has no Orca data.
    const fetch = window.fetch, items = m.D.push;
    window.fetch = (url, init) => String(url).endsWith('/push')
      ? Promise.resolve(Response.json({items, version:1})) : fetch(url, init);
    m.setOnline(true);
  });
  await expect(header).toBeEnabled();
  await expect(bell).toBeVisible();
  await expect(rows.locator('.work-entry')).toHaveCount(3);
  expect(await rows.boundingBox()).toEqual(before);
  await page.evaluate(() => { m.D.state.macSession = {locked:true}; m.emit('state'); });
  await expect(header).toBeHidden();
  await expect(bell).toBeHidden();
  await expect(hub.locator('.orca-count, .work-entry')).toHaveCount(0);
});

test('combined inbox opens when quiet, accepts updates and redacts on lock',async({page})=>{
  await open(page,true);
  const bell=page.locator('.orca-bell');
  await page.evaluate(()=>{
    m.D.push['orca-sessions'].data={ok:true,updatedAt:m.agentClock(),sessions:[]};
    m.emit('push');
  });
  await expect(bell.locator('b')).toHaveCount(0);
  await expect(bell).toHaveText('');
  await bell.click();
  await expect(page.locator('.queue-empty')).toHaveText('확인할 알림 없음');
  await page.evaluate(()=>{
    m.D.work={sessions:[],github:{myPrs:[{repo:'demo/tool',title:'테스트 실패',number:42,ci:'FAILURE',updated:m.agentClock()}]}};
    m.emit('work');
  });
  await expect(page.locator('.queue-row')).toContainText('테스트 실패');
  await expect(bell.locator('b')).toHaveText('1');
  await page.evaluate(()=>{m.D.state.macSession={locked:true};m.emit('state')});
  await expect(bell).toBeHidden();
  await expect(page.locator('.queue-dialog,.orca-count,.orca-bell b')).toHaveCount(0);
  await expect(page.locator('.orca-hub')).not.toContainText('테스트 실패');
});

test('three Galaxy home cards including Recent fit 7x3 and reflow at 7x4 without a data refresh', async ({page}) => {
  await page.setViewportSize({width:760, height:360});
  await open(page, true, 3);
  const hub = page.locator('.orca-hub');
  const recent = hub.locator('.work-entry.recent button');
  await page.evaluate(() => {
    const data = m.D.push['orca-sessions'].data, now = m.agentClock();
    const sessions = data.sessions.filter(s => s.id !== 3).map(s => s.id === 1 ? {
      ...s, title: '미리보기 동작 확인', recentlyUsed: true, lastActivityAt: now - 190 * 60000,
    } : s);
    m.D.push['orca-sessions'].data = {...data, sessions, updatedAt: now};
    m.emit('push');
  });
  await expect(recent).toHaveAccessibleName(/최근.*미리보기 동작 확인/);
  const layout = () => hub.evaluate(node => {
    const list = node.querySelector('.work-rows'), clip = list.getBoundingClientRect();
    const cards = [...list.querySelectorAll('.work-entry button')];
    const boxes = cards.map(b => b.getBoundingClientRect());
    if (boxes.length !== 3 || boxes.some(r => r.top < clip.top-1 || r.bottom > clip.bottom+1 ||
        r.left < clip.left-1 || r.right > clip.right+1 || r.height < 44)) return 'clipped';
    if (cards.some(b => b.scrollHeight > b.clientHeight+1 || b.scrollWidth > b.clientWidth+1)) return 'overflow';
    if (boxes.some(r => Math.abs(r.width - boxes[0].width) > 1)) return 'unequal';
    return new Set(boxes.map(r => r.y)).size;
  });
  await expect.poll(layout).toBe(1);
  await recent.focus();
  // Reproduce the measured content area after phone insets and page padding.
  for (const [width, height, rows] of [[413,152,1],[413,206,2],[348,132,1],[413,152,1]]) {
    await hub.evaluate((el, [w,h]) => {
      el.style.width = w + 'px';
      el.style.height = h + 'px';
    }, [width,height]);
    await expect.poll(layout).toBe(rows);
    await expect(recent).toBeFocused();
  }
  await expect(hub.locator('.work-entry strong')).toHaveText(['새 모바일 빌드 완료', '단위 테스트', '미리보기 동작 확인']);
  await recent.click();
  await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(1);
});

test('repository stays below each session title on phones, tablets and short busy rows', async ({page}) => {
  for (const [width,height,h,scale,count] of [[760,360,3,100,3],[760,360,4,100,3],[760,360,3,200,3],
    [760,360,3,100,6],[390,844,4,100,3],[1194,834,4,100,3]]) {
    await page.setViewportSize({width,height});
    await open(page,true,h,scale);
    await page.evaluate(count => {
      const feed=m.D.push['orca-sessions'], now=m.agentClock();
      feed.data={...feed.data, updatedAt:now, sessions:Array.from({length:count},(_,i)=>({
        id:i+1, project:i===0?'PhoneBox':'release-client-mobile', state:i===0?'waiting':'working',
        workspace:'worktree-'+i, agent:'Codex', title:'모바일 화면 확인과 배포 준비 '.repeat(4), lastActivityAt:now-i
      }))};
      m.emit('push');
    },count);
    const buttons=page.locator('.orca-hub .work-entry button');
    await expect(buttons).toHaveCount(count);
    await expect(buttons.first()).toHaveAccessibleName(/PhoneBox .*worktree-0.*Codex.*모바일 화면/);
    await expect.poll(()=>buttons.evaluateAll(nodes=>nodes.every((b,i)=>{
      const repo=b.querySelector('.work-meta'), title=b.querySelector('strong');
      const area=b.getBoundingClientRect(), name=repo.getBoundingClientRect(), text=title.getBoundingClientRect();
      return repo.textContent===(i===0?'PhoneBox':'release-client-mobile') &&
        name.width>50 && name.height>10 && name.bottom<=area.bottom+1 && name.top>=text.bottom-1 &&
        text.height>10 && text.top>=area.top-1 && b.scrollWidth<=b.clientWidth+1 &&
        b.scrollHeight<=b.clientHeight+1 && getComputedStyle(title).fontWeight==='400' &&
        (i!==0 || repo.firstChild.scrollWidth<=repo.firstChild.clientWidth+1);
    }))).toBe(true);
  }
});

test('home groups matching projects within their priority and opens the exact workspace', async ({page}) => {
  await page.setViewportSize({width:1194,height:834});
  await open(page,true);
  await page.evaluate(()=>{
    const feed=m.D.push['orca-sessions'], now=m.agentClock();
    feed.data={...feed.data,updatedAt:now,sessions:['app','api','app','api'].map((project,i)=>({
      id:i+1,project,workspace:'feature-'+i,title:'배포 확인',agent:'Codex',
      state:i===3?'waiting':'working',lastActivityAt:now-i
    }))};
    m.emit('push');
  });
  const cards=page.locator('.orca-hub .work-entry');
  await expect(cards.locator('.work-meta')).toHaveText(['api','app','app','api']);
  await expect(cards.locator('.orca-context')).toHaveText([3,0,2,1].map(i=>'feature-'+i+' · Codex'));
  await cards.nth(2).locator('button').click();
  expect(await page.evaluate(()=>window.sent)).toEqual([['/agent/api/run/orca-session-select?value=3','POST']]);
});

test('three home sessions keep equal cells when the fourth appears or leaves', async ({page}) => {
  for (const [width,height] of [[760,360],[1194,834]]) {
    await page.setViewportSize({width,height});
    await open(page,true,4);
    const cards = page.locator('.orca-hub .work-entry');
    const positions = () => cards.evaluateAll(nodes => nodes.map(node => {
      const {x,y,width,height} = node.getBoundingClientRect();
      return [...[x,y,width,height].map(Math.round),node.dataset.key];
    }));
    await expect(cards).toHaveCount(3);
    await expect.poll(() => positions().then(([a,b,c]) =>
      a[1] === b[1] && a[0] === c[0] && c[1] > a[1] && b[0] > a[0] &&
      [b,c].every(r => Math.abs(r[2]-a[2]) <= 1 && r[3] === a[3])
    )).toBe(true);
    const initial = await positions();
    for (const add of [true,false]) {
      await page.evaluate(add => {
        const source = m.D.push['orca-sessions'], data = source.data;
        const sessions = data.sessions.filter(s => s.id !== 20);
        if (add) sessions.push({id:20,state:'done',recentlyUsed:true,title:'모바일 화면 점검',lastActivityAt:m.agentClock()});
        source.data = {...data, sessions, updatedAt:m.agentClock()};
        m.emit('push');
      },add);
      await expect(cards).toHaveCount(add ? 4 : 3);
      await expect.poll(() => positions().then(rects => rects.slice(0,3))).toEqual(initial);
    }
  }
});

test('standalone Orca fits the space left by its search toolbar without resetting the filter', async ({page})=>{
  await page.setViewportSize({width:760,height:360});
  await open(page);
  const full=page.locator('.orca-widget:has(.work-tools)');
  const search=full.getByRole('searchbox');
  const rows=full.locator('.work-rows');
  await expect(rows.locator('.work-entry')).toHaveCount(3);
  await search.focus();
  const resize=async height=>{
    await full.evaluate((el,h)=>{el.style.width='413px';el.style.height=h+'px';},height);
    await expect.poll(()=>rows.evaluate(list=>{
      const box=list.getBoundingClientRect();
      return [...list.querySelectorAll('.work-entry button')].every(btn=>{
        const r=btn.getBoundingClientRect();
        return r.top>=box.top-1 && r.bottom<=box.bottom+1 && r.height>=44 && btn.scrollHeight<=btn.clientHeight+1;
      });
    })).toBe(true);
    await expect(search).toBeFocused();
    return rows.locator('.work-entry').first().evaluate(el=>el.getBoundingClientRect().height);
  };
  const low=await resize(152);
  await resize(206);
  await expect.poll(()=>rows.locator('.work-entry').first().evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThan(low);
  await search.fill('PhoneBox');
  await expect(rows.locator('.work-entry')).toHaveCount(2);
  await resize(152);
  await expect(search).toHaveValue('PhoneBox');
  await expect(rows.locator('.work-entry')).toHaveCount(2);
});

test('Orca preserves touch targets, status and accessible titles at the largest text setting', async ({page}) => {
  await page.setViewportSize({width:760,height:360});
  await open(page,true,3,200);
  const hub=page.locator('.orca-hub');
  for (const [width,height] of [[760,360],[640,320],[360,760],[1194,834],[760,360]]) {
    await page.setViewportSize({width,height});
    const cards=hub.locator('.work-entry button');
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toHaveAccessibleName(/입력 필요.*아이패드 UI 수정 확인/);
    if (width===360) await expect.poll(()=>cards.evaluateAll(buttons=>buttons.every(button=>{
      const title=button.querySelector('strong');
      return button.clientWidth>300 && title.scrollWidth<=title.clientWidth+1;
    }))).toBe(true);
    await expect.poll(()=>cards.evaluateAll(buttons=>
      buttons.every(b=>Math.abs(b.clientWidth-buttons[0].clientWidth)<=1)
    )).toBe(true);
    await expect.poll(()=>hub.evaluate(node=>{
      const list=node.querySelector('.work-rows');
      const box=list.getBoundingClientRect();
      return [...list.querySelectorAll('.work-entry button')].every(b=>{
        const r=b.getBoundingClientRect(), title=b.querySelector('strong'), status=b.querySelector('.work-status');
        return r.height>=44 && r.top>=box.top-1 && r.bottom<=box.bottom+1 && r.left>=box.left-1 && r.right<=box.right+1 &&
          b.scrollHeight<=b.clientHeight+1 && b.scrollWidth<=b.clientWidth+1 &&
          parseFloat(getComputedStyle(title).fontSize)>=26 && title.clientHeight>=26 && status.clientHeight>=20;
      });
    })).toBe(true);
  }
  await hub.locator('.orca-bell').click();
  await expect(page.locator('.queue-dialog .queue-row')).toHaveCount(2);
});

test('unsaved size changes in the PC editor reflow the live Orca preview', async ({page}) => {
  await page.setViewportSize({width:1440,height:980});
  await seed(page,true,3);
  await page.goto('/settings/#pages');
  await page.locator('#canvas .wb[data-i="0"]').click();
  const height = page.locator('#widget-panel-settings input[type=number]').last();
  await expect(height).toHaveValue('3');
  await page.locator('#stageSeg [data-v=live]').click();
  await page.locator('#stage .preview-device').selectOption('size:phone');
  const preview = page.frameLocator('#previewBox iframe');
  const hub = preview.locator('.orca-hub');
  await hub.evaluate(async () => {
    const m=await import('/panel/main.js');
    window.onAppPause(true);
    m.setOnline(true);
    const now=m.agentClock();
    m.D.push={'orca-sessions':{data:{ok:true,updatedAt:now,sessions:[1,2,3].map(id=>({
      id, state:id === 3 ? 'done' : 'working', recentlyUsed:true, title:'테스트 세션 '+id, lastActivityAt:now,
    }))}}};
    m.emit('push');
  });
  const shape = () => hub.locator('.work-rows').evaluate(list => {
    const box = list.getBoundingClientRect();
    const cards = [...list.querySelectorAll('.work-entry')].map(c=>c.getBoundingClientRect());
    if (cards.length !== 3 || cards.some(c=>c.bottom > box.bottom+1)) return null;
    if (cards.some(r=>Math.abs(r.width-cards[0].width)>1)) return null;
    return [new Set(cards.map(r=>r.top)).size, cards.filter(r=>r.top===cards[0].top).length];
  });
  await expect.poll(shape).toEqual([1,3]);
  for (const [value,layout] of [['4',[2,2]],['3',[1,3]]]) {
    await height.fill(value);
    await height.press('Tab');
    await expect.poll(shape).toEqual(layout);
  }
  await expect(hub.locator('.work-entry.recent button')).toBeDisabled();
});

test('a busy phone shows whole rows, scrolls to the final session and reclaims space when quiet',async({page})=>{
  await page.setViewportSize({width:760,height:360});
  await open(page,true,3);
  const list=page.locator('.orca-hub .work-rows');
  for (const count of [2,3,4,6,9,1,0,3]) {
    await page.evaluate(count=>{
      const data=m.D.push['orca-sessions'].data, now=m.agentClock();
      const sessions=Array.from({length:count},(_,i)=>({id:i+1,state:'working',title:'화면 배치 점검 '+i,project:'PhoneBox',lastActivityAt:now-i*60000}));
      m.D.push['orca-sessions'].data={...data,sessions,updatedAt:now};
      m.emit('push');
    },count);
    const cards=list.locator('.work-entry button');
    await expect(cards).toHaveCount(count);
    if (!count) {
      await expect(list.getByRole('status')).toBeVisible();
      continue;
    }
    const visible=()=>list.evaluate(node=>{
      const box=node.getBoundingClientRect();
      const cards=[...node.querySelectorAll('.work-entry button')].filter(b=>{
        const r=b.getBoundingClientRect();
        return r.top<box.bottom-1 && r.bottom>box.top+1;
      });
      if (cards.some(b=>{
        const r=b.getBoundingClientRect();
        return r.height<44 || r.top<box.top-1 || r.bottom>box.bottom+1 ||
          b.scrollHeight>b.clientHeight+1 || b.scrollWidth>b.clientWidth+1;
      })) return 'clipped';
      return cards.length;
    });
    await expect.poll(visible).toBe(Math.min(count,6));
    if(count>6) {
      await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
      await expect(cards.last()).toBeInViewport({ratio:0.99});
      await expect.poll(visible).toBe(6);
    }
  }
});

test('tablet home cards stay compact with one or two sessions and expand to three columns when busy', async ({page}) => {
  await page.setViewportSize({width:1194,height:834});
  await open(page,true);
  const rows=page.locator('.orca-hub .work-rows');
  for (const count of [2,1,9]) {
    await page.evaluate(count => {
      const data=m.D.push['orca-sessions'].data;
      const sample=data.sessions.find(s=>s.state==='working');
      const sessions=Array.from({length:count},(_,i)=>({...sample,id:i+1,title:'모바일 단축키 설정 화면과 주식 위젯 배치 개선 '+i}));
      m.D.push['orca-sessions'].data={...data,sessions,updatedAt:m.agentClock()};
      m.emit('push');
    },count);
    await expect(rows.locator('.work-entry')).toHaveCount(count);
    const layout=await rows.evaluate(list=>{
      const cards=[...list.querySelectorAll('.work-entry button')];
      const first=cards[0].getBoundingClientRect();
      return {
        columns:cards.filter(b=>b.getBoundingClientRect().top===first.top).length,
        width:first.width/list.clientWidth, height:first.height,
        title:parseFloat(getComputedStyle(cards[0].querySelector('strong')).fontSize),
        overflow:cards.some(b=>b.scrollHeight>b.clientHeight+1 || b.scrollWidth>b.clientWidth+1)
      };
    });
    expect(layout.columns).toBe(Math.min(3,count));
    expect(layout.width).toBeLessThanOrEqual(0.5);
    expect(layout.height).toBeGreaterThanOrEqual(96);
    expect(layout.height).toBeLessThanOrEqual(112);
    expect(layout.title).toBeLessThanOrEqual(18);
    expect(layout.overflow).toBe(false);
  }
});

test('the narrow Korean hub keeps visible status names and separate alert controls through rotation', async ({ page }) => {
  await page.setViewportSize({width:360,height:760});
  await open(page,true);
  const hub = page.locator('.orca-hub');
  const names = hub.locator('.orca-count > span');
  await expect(names).toHaveText(['입력', '진행', '새 완료']);
  for (const label of await names.all()) await expect(label).toBeVisible();
  for (const [width,height,scale] of [[360,760,100],[760,360,150],[760,360,200],[1194,834,200]]) {
    await page.setViewportSize({width,height});
    await hub.evaluate((node, scale) => {
      node.style.setProperty('--widget-font-scale', scale/100);
      node.classList.toggle('large-type', scale >= 135);
      node.classList.toggle('largest-type', scale > 150);
    }, scale);
    await expect.poll(() => hub.evaluate(node => {
      const elems = [...node.querySelectorAll('.orca-hub-head,.orca-page,.orca-bell')];
      const [head, toggle, bell] = elems.map(el => el.getBoundingClientRect());
      return bell.width >= 32 && toggle.right <= bell.left && bell.right <= head.right+1 &&
        elems.every(el => el.scrollWidth <= el.clientWidth+1);
    })).toBe(true);
  }
});
