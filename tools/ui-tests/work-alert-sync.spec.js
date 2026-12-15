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
      await expect(prompt(device)).toHaveText('입력 대기 1건');
      await expect(badge(device)).toHaveText('1');
      await prompt(device).click();
      await expect(message(device)).toContainText(request.title);
      await expect(device.locator('.queue-top button')).toHaveText('닫기');
      await expect(device.locator('.queue-foot')).toContainText('연결된 모든 기기에서 지워집니다');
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
    await expect(prompt(galaxy)).toHaveText('입력 대기 1건');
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
