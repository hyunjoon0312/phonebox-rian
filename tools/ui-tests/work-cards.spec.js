const { test, expect } = require('@playwright/test');

async function seed(page) {
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    localStorage.clear();
    const tile = (type,x,y,w,h) => ({ id:type+x, type, x,y,w,h,options:{} });
    localStorage.setItem('pb-demo-config', JSON.stringify({
      display:{language:'ko'}, night:{enabled:false}, rules:[],
      shortcuts:['orca-session-select','orca-session-open-completed','orca-sessions-refresh'].map(id=>({id,label:id})),
      pages:[{ id:'home',title:'Home',widgets:[tile('orca-sessions',0,0,7,6),tile('work-alert',7,0,4,2),tile('orca-sessions',7,2,2,2)] },
        {id:'orca-sessions',title:'Orca',widgets:[{...tile('html',0,0,12,6),id:'orca-session-list',options:{orcaControl:true}}]}]
    }));
  });
}

test('recommended widgets, original presets and searchable archive preserve catalog identity',async({page})=>{
  await page.setViewportSize({width:1320,height:970});
  await seed(page);
  await page.goto('/settings/#pages');
  const list=page.locator('#palette');
  await expect(list.locator('.pal:visible')).toHaveCount(12);
  await expect(list.locator('[data-widget="orca-sessions"]')).toBeVisible();
  const modes=page.locator('#paletteModes');
  const ids=[];
  for(const mode of ['library','extensions']){
    await modes.locator('[data-mode="'+mode+'"]').click();
    for (const toggle of await list.locator('[aria-expanded]').all()) await toggle.click();
    ids.push(...await list.locator('.pal').evaluateAll(rows=>rows.map(r=>r.dataset.widget)));
  }
  expect(new Set(ids).size).toBe(163);
  expect(ids.length).toBe(163);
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

async function open(page) {
  await seed(page);
  await page.goto('/panel/');
  await expect(page.locator('.work-cards')).toHaveCount(3);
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
  await expect(full.locator('.work-entry')).toContainText('보관 / feature-ios');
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
