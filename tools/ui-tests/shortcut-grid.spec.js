const { test, expect } = require('@playwright/test');

async function openGrid(page) {
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    const grid=(id,y,ids)=>({id,type:'shortcuts',x:0,y,w:7,h:2,options:{columns:3,ids}});
    localStorage.setItem('pb-demo-config',JSON.stringify({
      display:{language:'ko'},night:{enabled:false},rules:[],
      shortcuts:['Mail','Safari','Calendar','Photos'].map(label=>({id:label,label,icon:'🌐'})),
      pages:[{id:'home',title:'Home',widgets:[grid('one',0,['Mail','Safari','Calendar']),grid('two',2,['Calendar'])]}]
    }));
  });
  await page.goto('/panel/');
  await expect(page.locator('.grid-edit')).toHaveCount(2);
  await page.evaluate(async()=>{
    const m=window.m=await import('/panel/main.js');
    window.onAppPause(true);
    m.setOnline(true);
    m.D.state={...m.D.state,os:'macos'};
    m.setCfgVersion('987654321012345678');
    m.emit('state');
    const old=window.fetch;
    window.writes=[];
    window.runs=[];
    window.fetch=(url,init)=>{
      const u=new URL(url,location.href);
      if(u.pathname.endsWith('/apps')) return Promise.resolve(Response.json({supported:true,apps:[{id:'pages42',name:'Pages'}]}));
      if(u.pathname.includes('/run/')||u.pathname.endsWith('/apps/open')) window.runs.push(url);
      if(u.pathname.endsWith('/shortcuts')){
        const items=JSON.parse(u.searchParams.get('items'));
        window.writes.push({path:u.pathname,method:init.method,items,columns:u.searchParams.get('columns'),version:u.searchParams.get('version')});
        if(window.failure) return Promise.resolve(Response.json({},{status:window.failure}));
        const next=structuredClone(m.cfg);
        const ids=items.map((x,i)=>{
          if(x.id) return x.id;
          next.shortcuts.push({id:'new'+i,label:x.label||'Pages'});
          return 'new'+i;
        });
        Object.assign(next.pages[0].widgets[0].options,{ids,columns:Number(u.searchParams.get('columns')),emptyGrid:!ids.length});
        window.next=next;
        return Promise.resolve(Response.json({version:'999'}));
      }
      if(u.pathname.endsWith('/config')) return Promise.resolve(Response.json({version:'999',config:window.next||m.cfg}));
      return old(url,init);
    };
  });
  await page.locator('.grid-edit').first().click();
  return page.getByRole('dialog',{name:'단축키 편집'});
}

test('pick, reorder, add website and Mac app, save just one widget without running anything',async({page})=>{
  const panel=await openGrid(page);
  await panel.getByRole('button',{name:'뒤로 이동 · Mail'}).click();
  await panel.getByRole('button',{name:'위젯에서 빼기 · Calendar'}).click();
  await panel.getByRole('combobox').selectOption('4');
  await panel.getByRole('button',{name:'등록된 단축키'}).click();
  await panel.getByRole('searchbox').fill('photo');
  await panel.getByRole('button',{name:'위젯에 추가 · Photos'}).click();
  await panel.getByRole('button',{name:'웹사이트'}).click();
  await panel.getByLabel('웹사이트 주소').fill('file:///tmp/example');
  await panel.getByRole('button',{name:'위젯에 추가'}).click();
  await expect(panel.getByRole('status')).toContainText('HTTPS');
  await panel.getByLabel('웹사이트 주소').fill('example.com/docs?a=one&b=two');
  await panel.getByLabel('단축키 이름').fill('문서');
  await panel.getByRole('button',{name:'위젯에 추가'}).click();
  await panel.getByRole('button',{name:'Mac 앱'}).click();
  await panel.getByRole('button',{name:'위젯에 추가 · Pages'}).click();
  await panel.getByRole('button',{name:'저장'}).click();
  await expect(panel).toHaveCount(0);
  expect(await page.evaluate(()=>window.writes)).toEqual([{method:'POST',path:'/agent/api/widget/home/one/shortcuts',
    version:'987654321012345678',columns:'4',items:[{id:'Safari'},{id:'Mail'},{id:'Photos'},{url:'https://example.com/docs?a=one&b=two',label:'문서'},{app:'pages42'}]}]);
  await expect(page.locator('.deck-grid').first().locator('.k-label')).toHaveText(['Safari','Mail','Photos','문서','Pages']);
  await expect(page.locator('.deck-grid').last().locator('.k-label')).toHaveText(['Calendar']);
  expect(await page.evaluate(()=>window.runs)).toEqual([]);
});

test('drag by position, cancel, keyboard, lock, conflict and failed saves retain the original',async({page})=>{
  const panel=await openGrid(page);
  const rows=panel.locator('.grid-row');
  await rows.first().locator('.grid-grip').dragTo(rows.last());
  await expect(rows.last()).toContainText('Mail');
  await panel.getByRole('button',{name:'취소'}).click();
  await expect(page.locator('.grid-edit').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows.first()).toContainText('Mail');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.locator('.grid-edit').first().click();
  await page.evaluate(()=>{m.D.state.macSession={locked:true};m.emit('state');});
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.grid-edit').first()).toBeDisabled();
  await page.evaluate(()=>{m.D.state.macSession.locked=false;m.emit('state');window.failure=400;});
  await page.locator('.grid-edit').first().click();
  await panel.getByRole('button',{name:'앞으로 이동 · Calendar'}).click();
  await panel.getByRole('button',{name:'저장'}).click();
  await expect(panel.getByRole('status')).toContainText('확인하세요');
  await page.evaluate(()=>window.failure=409);
  await panel.getByRole('button',{name:'저장'}).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.deck-grid').first().locator('.k-label')).toHaveText(['Mail','Safari','Calendar']);
  expect(await page.evaluate(()=>window.runs)).toEqual([]);
  expect(await page.evaluate(()=>window.writes.length)).toBe(2);
});
