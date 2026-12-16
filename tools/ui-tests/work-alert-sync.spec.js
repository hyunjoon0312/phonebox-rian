const { test, expect } = require('@playwright/test');

const scope = '84b33dc63a2d49f79f194ca620bb049b';
const request = { tool:'claude', id:'inbox-test', title:'홈 카드 검토', status:'waiting', since:1912000000000 };
const initial = () => ({ scope, version:0, read:[] });

// Compute the legacy marker independently of the panel so upgrades keep matching old dismissals.
function inputMarker({tool, id, since}) {
  const key = [tool, id, 'input', since].join('/');
  return Array.from(key).reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619), 2166136261).toString(36);
}

async function openPanel(page, post, width = 760, height = 360) {
  await page.setViewportSize({width,height});
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config',JSON.stringify({
      display:{language:'ko',idleReturnSec:0},night:{enabled:false},rules:[],
      shortcuts:['orca-session-select','orca-session-open-completed'].map(id=>({id,label:id})),
      pages:[{id:'home',title:'Home',widgets:[
        {id:'time',type:'clock',x:0,y:0,w:5,h:3,options:{status:true,weather:false}},
        {id:'hub',type:'orca-sessions',x:5,y:0,w:7,h:3,options:{homeAlerts:true}},
      ]}],
    }));
  });
  await page.exposeFunction('sendChanges',post);
  await page.goto('/panel/');
  await expect(page.locator('.orca-hub')).toBeVisible();
  await page.evaluate(async()=>{
    const m=window.m=await import('/panel/main.js');
    window.onAppPause(true);
    m.setOnline(true);
    m.D.state={...m.D.state,host:'Tests',macSession:{locked:false},update:null};
    m.D.work={sessions:[]};
    m.D.push={'orca-sessions':{data:{ok:true,updatedAt:m.agentClock(),sessions:[]}}};
    const original=window.fetch;
    window.commands=[];
    window.fetch=async(url,init)=>{
      if(String(url).includes('/work/alerts?')){
        const res=await window.sendChanges(String(url),init.method);
        return Response.json(res,{status:res.status||200});
      }
      if(String(url).includes('/run/')) {
        window.commands.push([url,init.method]);
        return Response.json({ok:true});
      }
      return original(url,init);
    };
    m.emit('state');
    m.emit('push');
  });
}
const update = (page,alerts,sessions=[request]) => page.evaluate(frame=>m.applyWork(frame),{alerts,sessions});
const badge = page => page.locator('.orca-bell b');
const prompt = page => page.locator('.status .smini');
const dismiss = page => page.getByRole('button',{name:/이 알림만 지우기/}).first().click();
const message = page => page.locator('.queue-row');
async function noWaiting(page) {
  await expect(prompt(page)).toHaveCount(0);
  await expect(badge(page)).toHaveCount(0);
}

for (const via of ['', 'usb']) {
  test('the waiting target stays under a finger when the Mac name arrives over ' + (via || 'an unknown transport'), async ({ page }) => {
    await page.addInitScript(transport => { window.Android = { transport: () => transport }; }, via);
    await openPanel(page, initial);
    await update(page, initial());
    expect(await page.evaluate(() => m.transport())).toBe(via);
    const waiting = prompt(page);
    await expect(waiting).toBeVisible();
    const before = await waiting.boundingBox();
    await page.mouse.move(before.x + 3, before.y + before.height / 2);
    await page.mouse.down();
    await page.evaluate(() => { m.D.state.host = 'Studio MacBook Pro'; m.emit('state'); });
    await expect(page.locator('.clock-summary')).toHaveAccessibleName(/Studio MacBook Pro/);
    expect(await waiting.boundingBox()).toEqual(before);
    await page.mouse.up();
    await expect(message(page)).toContainText(request.title);
  });
}

test('iPad dismissal clears the Galaxy queue and both clocks without answering the prompt', async ({page,browser,baseURL})=>{
  const galaxy=await browser.newPage({baseURL});
  const calls=[];
  let snapshot=initial();
  const post=async(url,method)=>{
    calls.push({url,method});
    const q=new URL(url,'https://test.invalid').searchParams;
    snapshot={...snapshot,version:snapshot.version+1,read:[...snapshot.read,q.get('read')]};
    await galaxy.evaluate(alerts=>m.applyWork({...m.D.work,alerts}),snapshot);
    return snapshot;
  };
  try {
    await openPanel(page,post,1194,834);
    await openPanel(galaxy,post);
    for(const device of [page,galaxy]){
      await update(device,snapshot);
      await expect(prompt(device)).toHaveText('입력 필요 1건');
      await expect(badge(device)).toHaveText('1');
      await prompt(device).click();
      await expect(message(device)).toContainText(request.title);
      await expect(device.locator('.queue-top button')).toHaveText('닫기');
      await expect(device.locator('.queue-foot')).toContainText('알림을 지우면 연결된 모든 기기에서 사라집니다.');
    }
    await dismiss(page);
    for(const device of [page,galaxy]){
      await noWaiting(device);
      await expect(device.locator('.queue-empty')).toHaveText('확인할 알림 없음');
      expect(await device.evaluate(()=>m.D.work.sessions[0].status)).toBe('waiting');
      expect(await device.evaluate(()=>window.commands)).toEqual([]);
      // An earlier work frame in flight cannot bring the same dismissal back.
      await update(device,initial());
      await noWaiting(device);
    }
    expect(calls).toEqual([{method:'POST',url:expect.stringMatching(new RegExp('^/agent/api/work/alerts\\?scope='+scope+'&read=-?[0-9a-z]{1,7}$'))}]);
    // The next prompt on the very same session is a new event.
    const next={...request,since:request.since+1};
    await update(galaxy,snapshot,[next,{...request,id:'old',recent:false}]);
    await expect(prompt(galaxy)).toHaveText('입력 필요 1건');
    await expect(message(galaxy)).toHaveCount(1);
    await message(galaxy).getByText(request.title).click();
    await expect(galaxy.locator('.session-panel')).toContainText(request.title);
    await noWaiting(galaxy);
    await expect.poll(()=>calls.length).toBe(2);
    expect(calls[1].url).not.toBe(calls[0].url);
  } finally {await galaxy.close();}
});

test('a polling tablet refreshes an open inbox once when a newer read version arrives', async ({ page }) => {
  await openPanel(page, () => { throw Error('Unexpected write'); }, 1194, 834);
  await update(page, initial());
  await prompt(page).click();
  await expect(message(page)).toHaveCount(1);
  await page.evaluate(id => {
    const original = window.fetch;
    window.reads = 0;
    window.fetch = (url, init) => {
      if (String(url) !== '/agent/api/work') return original(url, init);
      window.reads++;
      return new Promise(resolve => {
        window.reply = () => resolve(Response.json({...m.D.work, alerts: {...m.D.work.alerts, version: 1, read: [id]}}));
      });
    };
    window.stateWithVersion = workAlertVersion => m.applyState({host:'Tests', macSession:{locked:false}, workAlertVersion});
    stateWithVersion(undefined);
    stateWithVersion(0);
    window.onAgentStream('open');
    stateWithVersion(1);
    window.onAgentStream('close');
  }, inputMarker(request));
  expect(await page.evaluate(() => window.reads)).toBe(0);
  await page.evaluate(() => { stateWithVersion(1); stateWithVersion(1); });
  await expect.poll(() => page.evaluate(() => window.reads)).toBe(1);
  await expect(message(page)).toHaveCount(1);
  await page.evaluate(() => window.reply());
  await noWaiting(page);
  await expect(page.locator('.queue-empty')).toHaveText('확인할 알림 없음');
  await page.evaluate(() => { stateWithVersion(1); stateWithVersion(0); });
  expect(await page.evaluate(() => window.reads)).toBe(1);
  expect(await page.evaluate(() => window.commands)).toEqual([]);
});

test('an existing local dismissal migrates only the matching live event and waits through a disconnect', async ({page})=>{
  const calls=[];
  await openPanel(page,(url)=>{
    calls.push(url);
    const id=new URL(url,'https://test.invalid').searchParams.get('read');
    return calls.length===1?{status:503}:{...initial(),read:[id],version:1};
  });
  // Reproduce the pre-upgrade storage using a panel connected to an older Mac.
  await update(page,undefined);
  await page.locator('.orca-bell').click();
  await dismiss(page);
  await noWaiting(page);
  expect(calls).toEqual([]);
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{m.D.state.host='';});
  await update(page,initial(),[{...request,since:request.since-1}]);
  await expect(prompt(page)).toBeVisible();
  expect(calls).toEqual([]);
  await page.evaluate(()=>{m.D.state.host='Tests';m.emit('state');});
  await update(page,initial());
  await noWaiting(page);
  await expect.poll(()=>calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  await expect.poll(()=>page.evaluate(s=>m.store.get('desk-outbox:'+s,null),scope)).toEqual([]);
  await update(page,{...initial(),scope:'c'.repeat(32)});
  await expect(badge(page)).toHaveText('1');
  await update(page,{...initial(),version:1,read:[new URL(calls[0],'https://test.invalid').searchParams.get('read')]});
  await noWaiting(page);
  // An undo on a different panel must not trigger the legacy migration again.
  await update(page,{...initial(),version:2});
  await expect(badge(page)).toHaveText('1');
  expect(calls.length).toBe(2);
});

test('a verified Orca open reads only the tapped request, never the newer one or a failed one',async({page})=>{
  const calls=[];
  await openPanel(page,(url)=>{
    calls.push(url);
    return {...initial(),version:calls.length,read:calls.map(u=>new URL(u,'https://test.invalid').searchParams.get('read'))};
  });
  await update(page,initial(),[]);
  const push=(at,ok,id,updatedAt)=>page.evaluate(({at,ok,id,updatedAt})=>{
    m.D.push['orca-sessions'].data={ok:true,updatedAt:m.agentClock(),sessions:[
      {id:9,title:'패널 테스트',state:'waiting',updatedAt}
    ]};
    m.D.push['orca-session-result']={data:{at,ok,id}};
    m.emit('push');
  },{at,ok,id,updatedAt});
  await push(0,true,0,10);
  await page.locator('.orca-bell').click();
  await message(page).getByText('패널 테스트').click();
  await push(1,true,2,10);
  await expect(message(page).locator('button').first()).toBeDisabled();
  await push(2,false,9,10);
  await expect(message(page).locator('button').first()).toBeEnabled();
  expect(calls).toEqual([]);
  await message(page).getByText('패널 테스트').click();
  await push(3,true,9,11);
  await expect(page.locator('.queue-dialog')).toHaveCount(0);
  await expect.poll(()=>calls.length).toBe(1);
  await expect(badge(page)).toHaveText('1');
  await page.locator('.orca-hub .work-entry button').click();
  await push(4,true,9,11);
  await expect(badge(page)).toHaveCount(0);
  await expect.poll(()=>calls.length).toBe(2);
  expect(calls[1]).not.toBe(calls[0]);
  await expect(page.locator('.orca-hub .work-entry')).toContainText('패널 테스트');
});

test('a banner opens its request and a remote dismissal retires an already visible banner',async({page})=>{
  let snapshot=initial();
  await openPanel(page,(url)=>{
    const id=new URL(url,'https://test.invalid').searchParams.get('read');
    snapshot={...snapshot,version:snapshot.version+1,read:[...snapshot.read,id]};
    return snapshot;
  });
  const start = since=>update(page,snapshot,[{...request,status:'busy',since}]);
  await start(1);
  await update(page,snapshot);
  const toast=page.locator('#toast');
  await expect(toast).toHaveClass(/\btap\b/);
  await toast.press('Enter');
  await expect(page.locator('.session-panel')).toContainText(request.title);
  await noWaiting(page);
  await expect.poll(()=>snapshot.version).toBe(1);
  await page.keyboard.press('Escape');
  await start(2);
  const current={...request,since:request.since+1};
  await update(page,snapshot,[current]);
  await expect(toast).toHaveClass(/\bon\b/);
  const id=inputMarker(current);
  await update(page,{...snapshot,version:2,read:[...snapshot.read,id]},[current]);
  await noWaiting(page);
  await expect(toast).not.toHaveClass(/\bon\b/);
  await expect(toast).not.toHaveAttribute('tabindex');
  expect(snapshot.version).toBe(1);
});

for (const [width,height] of [[760,360],[390,844],[1194,834]]) {
  test('one dismissal keeps the next target steady and undo restores keyboard focus at '+width, async ({page})=>{
    const posts=[];
    await openPanel(page,async url=>{
      const q=new URL(url,'https://test.invalid').searchParams;
      posts.push(q);
      return { ...initial(),version:posts.length, read:q.has('read')?[q.get('read')]:[] };
    },width,height);
    await update(page,initial(),[0,1,2].map(i=>({...request,id:'q'+i,title:'문서 '+i,since:request.since-i})));
    await prompt(page).focus();
    await page.keyboard.press('Enter');
    const close=page.locator('.queue-top button');
    const remove=i=>page.getByRole('button',{name:'이 알림만 지우기 · 문서 '+i,exact:true});
    await expect(close).toBeFocused();
    const c=await close.boundingBox(),r=await remove(1).boundingBox();
    await remove(0).focus();
    await page.keyboard.press('Enter');
    await expect(message(page)).toHaveCount(2);
    expect(Math.abs((await close.boundingBox()).y-c.y)).toBeLessThan(1);
    expect(Math.abs((await remove(1).boundingBox()).y-r.y)).toBeLessThan(1);
    const undo=page.locator('.queue-undo button');
    await expect(undo).toBeFocused();
    await expect(page.locator('.queue-dialog')).not.toContainText('문서 0');
    await page.keyboard.press('Enter');
    await expect(remove(0)).toBeFocused();
    await expect.poll(()=>posts.length).toBe(2);
    expect(posts[1].get('unread')).toBe(posts[0].get('read'));
    await page.locator('.queue-tabs [data-kind=failed]').click();
    expect(Math.abs((await close.boundingBox()).y-c.y)).toBeLessThan(1);
    await page.keyboard.press('Escape');
    await expect(prompt(page)).toBeFocused();
    expect(await page.evaluate(()=>window.commands)).toEqual([]);
  });
}

test('a slow read cannot undo a newer prompt and the last dismissal returns to the clock',async({page})=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const posts=[];
  await openPanel(page,async url=>{
    posts.push(url);
    await gate;
    return {...initial(),version:1,read:[inputMarker(request)]};
  });
  try{
    await update(page,initial());
    await prompt(page).click();
    await dismiss(page);
    await expect(page.locator('.queue-undo button')).toBeVisible();
    await update(page,initial(),[{...request,title:'새 질문',since:request.since+10}]);
    await expect(message(page)).toHaveText([/새 질문/]);
    await expect(page.locator('.queue-undo')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(prompt(page)).toBeFocused();
    await prompt(page).click();
    await dismiss(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('.clock-summary')).toBeFocused();
    expect(posts).toHaveLength(1);
  } finally { release(); }
});

test('rotation keeps the focused alert, filter and undo, and locking still hides them', async ({page})=>{
  const read = new Set();
  let version = 0;
  await openPanel(page, async url=>{
    const qs = new URL(url,'https://test.invalid').searchParams;
    if (qs.has('read')) read.add(qs.get('read'));
    if (qs.has('unread')) read.delete(qs.get('unread'));
    return {...initial(), version:++version, read:[...read]};
  });
  await update(page,initial(),[request,{...request,id:'two',title:'문서 2',since:request.since-1}]);
  await prompt(page).click();
  const input = page.locator('.queue-tabs [data-kind=input]');
  await input.click();
  await dismiss(page);
  const undo = page.locator('.queue-undo button');
  await undo.focus();
  await page.setViewportSize({width:375,height:812});
  await expect(page.locator('.w-orca-sessions')).toHaveCSS('grid-column-start','1');
  await expect(input).toHaveAttribute('aria-pressed','true');
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(message(page)).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(prompt(page)).toBeFocused();
  await expect.poll(()=>read.size).toBe(0);

  await prompt(page).click();
  await dismiss(page);
  await page.setViewportSize({width:760,height:360});
  await expect(page.locator('.w-orca-sessions')).toHaveCSS('grid-column-start','6');
  await expect(undo).toBeVisible();
  await page.evaluate(()=>{m.D.state.macSession.locked=true; m.emit('state');});
  await expect(page.locator('.queue-dialog')).toHaveCount(0);
  await expect(page.locator('.queue-undo')).toHaveCount(0);
  await page.evaluate(()=>{m.D.state.macSession.locked=false; m.emit('state');});
  await prompt(page).click();
  await expect(page.locator('.queue-dialog')).toBeVisible();
  await page.evaluate(()=>{m.setOnline(false); m.emit('state');});
  await expect(page.locator('.queue-dialog')).toHaveCount(0);
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
});

test('a custom upright page that omits the alert widget cannot leave a detached dialog',async({page})=>{
  await openPanel(page,async()=>initial());
  await page.evaluate(()=>{
    const home=m.cfg.pages[0];
    home.upright=true;
    home.widgets[0].upright={x:0,y:0,w:6,h:6};
    m.buildLayout();
  });
  await update(page,initial());
  await prompt(page).click();
  await expect(page.locator('.queue-dialog')).toBeVisible();
  await page.setViewportSize({width:375,height:812});
  await expect(page.locator('.w-orca-sessions')).toHaveCount(0);
  await expect(page.locator('.queue-dialog')).toHaveCount(0);
  await page.setViewportSize({width:760,height:360});
  await expect(badge(page)).toHaveText('1');
  await expect(page.locator('.queue-dialog')).toHaveCount(0);
});

test('consecutive dismissals keep the next row in place and can be undone separately', async ({page})=>{
  const read = new Set();
  let version = 0;
  await openPanel(page, async url=>{
    const q = new URL(url,'https://test.invalid').searchParams;
    if (q.has('read')) read.add(q.get('read'));
    if (q.has('unread')) read.delete(q.get('unread'));
    return {...initial(),version:++version,read:[...read]};
  },390,844);
  const items = [0,1,2].map(i=>({...request,id:'r'+i,title:'문서 '+i,since:request.since-i}));
  await update(page,initial(),items);
  await prompt(page).click();
  const remove = i=>page.getByRole('button',{name:'이 알림만 지우기 · 문서 '+i,exact:true});
  const prior = await remove(2).boundingBox();
  await remove(0).click();
  const second = await remove(1).boundingBox();
  await remove(1).click();
  expect(await remove(2).boundingBox()).toEqual(prior);
  await page.mouse.click(second.x+20,second.y+20);
  await expect(remove(2)).toBeVisible();
  const undo = page.locator('.queue-undo button');
  await expect(undo).toHaveCount(2);
  await expect(page.locator('.queue-origin')).toHaveText(['문서 0', '문서 1']);
  await expect(page.locator('.queue-removed > span')).toHaveText(['알림을 지웠습니다', '알림을 지웠습니다']);
  await expect(undo.first()).toHaveAccessibleName('되돌리기 · 문서 0');
  await expect(undo.last()).toHaveAccessibleName('되돌리기 · 문서 1');
  // The two undo slots used to keep their tall portrait height and hide
  // part of the only remaining row behind the footer in landscape.
  await page.setViewportSize({width:812,height:375});
  await expect(page.locator('.w-orca-sessions')).toHaveCSS('grid-column-start','6');
  const list = page.locator('.queue-list');
  expect(await list.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1);
  await expect(undo).toHaveCount(2);
  await undo.last().click();
  await expect(remove(1)).toBeVisible();
  await expect(remove(0)).toHaveCount(0);
  await undo.click();
  await expect(badge(page)).toHaveText('3');
  await expect.poll(()=>read.size).toBe(0);
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
});

test('undo during a slow read restores just that event on the second panel', async ({page,browser,baseURL})=>{
  const phone=await browser.newPage({baseURL});
  let release;
  const delayed=new Promise(resolve=>{release=resolve;});
  let snapshot=initial();
  const ops=[];
  const post=async url=>{
    const q=new URL(url,'https://test.invalid').searchParams;
    const op=q.has('unread')?'unread':'read';
    ops.push([op,q.get(op)]);
    if(op==='read') await delayed;
    snapshot={...initial(),version:ops.length,read:op==='read'?[q.get(op)]:[]};
    await update(phone,snapshot);
    return snapshot;
  };
  try {
    await openPanel(page,post,1194,834);
    await openPanel(phone,post);
    for(const device of [page,phone]) {
      await update(device,snapshot);
      await prompt(device).click();
    }
    await dismiss(page);
    await noWaiting(page);
    await page.locator('.queue-undo button').click();
    await expect(badge(page)).toHaveText('1');
    await expect.poll(()=>ops.length).toBe(1);
    release();
    await expect.poll(()=>ops.length).toBe(2);
    expect(ops).toEqual([['read',inputMarker(request)],['unread',inputMarker(request)]]);
    for(const device of [page,phone]) {
      await expect(badge(device)).toHaveText('1');
      await expect(prompt(device)).toHaveText('입력 필요 1건');
      await expect(message(device)).toContainText(request.title);
      await expect(device.locator('.queue-undo')).toHaveCount(0);
      expect(await device.evaluate(()=>window.commands)).toEqual([]);
    }
  } finally {release();await phone.close();}
});

test('an inbox refresh between pressing and releasing does not swallow the first tap', async ({page})=>{
  const writes=[];
  await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
  await openPanel(page, url=>{
    const key=new URL(url,'https://test.invalid').searchParams.get('read');
    writes.push(key);
    return {...initial(),version:writes.length,read:writes};
  });
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00Z'));
  const now=await page.evaluate(()=>m.agentClock());
  const sessions=[{...request,since:now-59_990},{...request,id:'two',title:'다른 작업',since:now-69_000}];
  await update(page,initial(),sessions);
  await prompt(page).click();
  const first=page.getByRole('button',{name:'이 알림만 지우기 · 홈 카드 검토',exact:true});
  const box=await first.boundingBox();
  await page.mouse.move(box.x+box.width/2, box.y+box.height/2);
  await page.mouse.down();
  const detail=message(page).first().locator('button').first();
  await expect(detail).toHaveAccessibleName(/방금/);
  // A clock change must update the text, including its accessible name, in place.
  await page.clock.fastForward(20);
  const connected=await first.evaluate(button=>{
    m.emit('tick');
    m.emit('state');
    const data=m.D.push['orca-sessions'].data;
    m.D.push['orca-sessions'].data={...data, sessions:[{id:81,title:'별도 세션',state:'working',updatedAt:m.agentClock()}]};
    m.emit('push');
    return button.isConnected;
  });
  await expect(detail).not.toHaveAccessibleName(/방금/);
  await expect(detail.locator('small')).toHaveText(/1.+전/);
  await page.mouse.up();
  expect(connected).toBe(true);
  await expect(message(page)).toHaveCount(1);
  await expect(message(page)).toContainText('다른 작업');
  expect(writes).toHaveLength(1);
});
