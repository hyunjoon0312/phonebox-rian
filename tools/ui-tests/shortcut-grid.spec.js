const { test, expect } = require('@playwright/test');

async function start(page, desktop = true) {
  if (desktop) await page.setViewportSize({width:1440,height:960});
  await page.addInitScript(() => { window.__demoOs = 'macos'; });
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    const grid=(id,y,ids)=>({id,type:'shortcuts',x:0,y,w:7,h:2,options:{columns:3,ids}});
    localStorage.setItem('pb-demo-config',JSON.stringify({
      display:{language:'ko'},night:{enabled:false},rules:[],
      shortcuts:['Mail','Safari','Calendar','Photos'].map(label=>({id:label,label,icon:'🌐',cmd:'builtin:mute'})),
      pages:[{id:'home',title:'Home',widgets:[grid('one',0,['Mail','Safari','Calendar']),grid('two',2,[])]}]
    }));
  });
  await page.goto(desktop ? '/settings/#pages' : '/panel/');
  await expect(page.locator(desktop ? '.sg-tile' : '.w-shortcuts')).toHaveCount(2);
}
const saved = page => page.evaluate(()=>JSON.parse(localStorage.getItem('pb-demo-config')));
async function save(page) {
  await page.locator('#save').click();
  await expect(page.locator('#revert')).toBeDisabled();
  return saved(page);
}

test('add from layout, reorder by keyboard and drag, remove only from this widget',async({page})=>{
  await start(page);
  await page.locator('.sg-tile').first().click();
  const picker=page.locator('.sg-picker'), rows=page.locator('.sg-row');
  await expect(picker.locator('button:disabled')).toHaveCount(3);
  await picker.locator('input').fill('zzz');
  await expect(picker).toContainText('검색 결과가 없습니다');
  await picker.locator('input').fill('photos');
  await picker.getByText('Photos').click();
  await expect(rows).toHaveCount(4);
  await rows.last().locator('[data-act=up]').press('Enter');
  await expect(rows.nth(2)).toContainText('Photos');
  await rows.first().dragTo(rows.last());
  await expect(rows.last()).toContainText('Mail');
  await rows.first().locator('[data-act=remove]').click();
  expect((await saved(page)).pages[0].widgets[0].options.ids).toEqual(['Mail','Safari','Calendar']);
  const data=await save(page);
  expect(data.shortcuts).toHaveLength(4);
  expect(data.pages[0].widgets[0].options.ids).toEqual(['Photos','Calendar','Mail']);
  expect(data.pages[0].widgets[1].options.ids).toEqual([]);
});

test('website validation, Mac picker, duplicates and Revert share the desktop draft',async({page})=>{
  await start(page);
  await page.locator('.sg-tile').first().click();
  const picker=page.locator('.sg-picker');
  await picker.locator('[data-mode=web]').click();
  await picker.locator('input').first().fill('http://example.org');
  await picker.locator('button[type=submit]').click();
  await expect(picker).toContainText('HTTPS');
  await picker.locator('input').first().fill('example.org');
  await picker.locator('button[type=submit]').click();
  await expect(page.locator('.sg-row').last()).toContainText('example.org');
  await page.locator('.grid-new').click();
  await picker.locator('[data-mode=web]').click();
  await picker.locator('input').first().fill('https://example.org/');
  await picker.locator('button[type=submit]').click();
  await expect(picker).toContainText('이미 추가한');
  await picker.locator('[data-mode=app]').click();
  await picker.locator('input').fill('Finder');
  await picker.getByText('Finder').click();
  await expect(page.locator('.sg-row')).toHaveCount(5);
  expect((await saved(page)).shortcuts).toHaveLength(4);
  await page.locator('#revert').click();
  await page.locator('.sg-tile').first().click();
  await expect(picker.locator('.sg-results button')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(page.locator('#save')).toBeDisabled();
});

test('new sites and apps join the library and appear in automatic grids on save',async({page})=>{
  await start(page);
  await page.locator('.sg-tile').last().click();
  await page.locator('[data-mode=web]').click();
  await page.locator('.sg-body input').first().fill('example.org');
  await page.locator('.sg-body input').last().fill('Docs');
  await page.locator('.sg-body button[type=submit]').click();
  await expect(page.locator('.sg-row')).toHaveCount(5);
  await page.locator('.grid-new').click();
  await page.locator('[data-mode=app]').click();
  await page.locator('.sg-results').getByText('Finder').click();
  await expect(page.locator('.sg-row')).toHaveCount(6);
  const data=await save(page);
  expect(data.shortcuts[4]).toMatchObject({cmd:'https://example.org/',label:'Docs',siteIcon:true});
  expect(data.shortcuts[5]).toMatchObject({cmd:'/Applications/Finder.app'});
  expect(data.pages[0].widgets[1].options.ids).toEqual([]);
  await page.goto('/panel/');
  await expect(page.locator('.w-shortcuts').last().locator('.key')).toHaveCount(6);
  await expect(page.locator('.w-shortcuts').first().locator('.key')).toHaveCount(3);
});

test('switching from all to custom and removing the last shortcut keeps the grid empty',async({page})=>{
  await start(page);
  await page.locator('.wb').last().click();
  await page.locator('.sg-reset').click();
  await page.locator('.grid-new').click();
  await page.locator('.sg-results').getByText('Mail').click();
  await page.locator('.sg-row [data-act=remove]').click();
  const data=await save(page);
  expect(data.pages[0].widgets[1].options).toMatchObject({emptyGrid:true,ids:[],columns:3});
  await page.goto('/panel/');
  await expect(page.locator('.w-shortcuts').last()).toContainText('컴퓨터의 PhoneBox 설정');
  await expect(page.locator('.w-shortcuts').last().locator('button')).toHaveCount(0);
});

test('tablet and phone grids only show launch keys and keep the selected columns',async({page})=>{
  await page.setViewportSize({width:1194,height:834});
  await start(page,false);
  const keys=page.locator('.w-shortcuts').first().locator('.key');
  for(const size of [{width:1194,height:834},{width:834,height:1194}]){
    await page.setViewportSize(size);
    await expect(keys).toHaveCount(3);
    await expect(keys.first()).toHaveCSS('width','120px');
    await expect(keys.first()).toHaveCSS('height','76px');
    await expect(keys.first().locator('.k-label')).toHaveCSS('font-size','13px');
    expect(await keys.evaluateAll(nodes=>new Set(nodes.map(k=>k.offsetTop)).size)).toEqual(1);
    await expect(page.locator('.w-shortcuts button:not(.key),.grid-edit,.grid-dialog')).toHaveCount(0);
  }
  await page.setViewportSize({width:760,height:360});
  await expect(keys.first().locator('.k-label')).toHaveCSS('font-size','10px');
  await expect(page.locator('.w-shortcuts button:not(.key),.grid-edit,.grid-dialog')).toHaveCount(0);
});

test('many tablet shortcuts scroll without shrinking buttons',async({page})=>{
  await page.setViewportSize({width:1194,height:834});
  await page.addInitScript(()=>localStorage.setItem('pb-demo-config',JSON.stringify({
    night:{enabled:false},rules:[],
    shortcuts:Array.from({length:24},(_,i)=>({id:'s'+i,icon:'🔒',label:'화면 잠금 '+i})),
    pages:[{id:'home',title:'Home',widgets:[{id:'deck',type:'shortcuts',x:0,y:0,w:7,h:2,options:{columns:4}}]}]
  })));
  await page.goto('/panel/');
  const keys=page.locator('.deck-grid .key');
  await expect(keys).toHaveCount(24);
  await expect(keys.first()).toHaveCSS('height','60px');
  await keys.last().scrollIntoViewIfNeeded();
  await expect(keys.last()).toBeInViewport({ratio:0.95});
});

test('a newly created grid starts empty and the picker never runs a shortcut',async({page})=>{
  await start(page);
  await page.evaluate(()=>{
    window.requests=[];
    const base=window.fetch;
    window.fetch=(url,opts)=>{
      const path=String(url);
      if(path.includes('/run/') || path.includes('/apps/open') || path.includes('/api/widget/')) window.requests.push(path);
      return base(url,opts);
    };
    const d=widgetDef('shortcuts');
    addWidget({...d,w:4,h:2});
  });
  await expect(page.locator('.sg-tile')).toHaveCount(3);
  await expect(page.locator('.sg-row')).toHaveCount(0);
  await page.locator('.sg-tile').last().click();
  await page.locator('.sg-results').getByText('Photos').click();
  await expect(page.locator('.sg-row')).toHaveCount(1);
  await page.locator('.sg-editor input').check();
  await expect(page.locator('.sg-row')).toHaveCount(4);
  await page.locator('.sg-row').first().locator('[data-act=down]').click();
  await expect(page.locator('.sg-editor input')).not.toBeChecked();
  const data=await save(page);
  expect(data.pages[0].widgets[2].options.ids).toEqual(['Safari','Mail','Calendar','Photos']);
  expect(await page.evaluate(()=>window.requests)).toEqual([]);
});

test('Mac app list retries a failed request and cancels without modifying the widget',async({page})=>{
  await start(page);
  await page.evaluate(()=>{
    const base=window.fetch;
    let fail=true;
    window.fetch=(url,opts)=>{
      if(fail && String(url)==='/api/apps') { fail=false; return Promise.resolve(new Response(null,{status:503})); }
      return base(url,opts);
    };
  });
  await page.locator('.sg-tile').first().click();
  await page.locator('[data-mode=app]').click();
  await page.locator('.sg-message button').click();
  await expect(page.locator('.sg-results').getByText('Finder')).toBeVisible();
  await page.locator('.sg-picker .sg-head button').click();
  await expect(page.locator('#save')).toBeDisabled();
});

test('Mac apps are available immediately even with a slow info request',async({page})=>{
  await page.addInitScript(()=>{
    const fetch=window.fetch;
    Object.defineProperty(window,'fetch',{
      configurable:true, get(){return this.currentFetch || fetch;},
      set(next){this.currentFetch=(url,opts)=>String(url)==='/api/info'?new Promise(()=>{}):next(url,opts);}
    });
  });
  await start(page);
  await page.locator('.sg-tile').first().click();
  await expect(page.locator('.sg-tabs [data-mode=app]')).toBeVisible();
});

test('automatic desktop and panel grids omit value-only Orca commands and keep explicit keys',async({page})=>{
  await start(page);
  const data=await saved(page);
  const keys=['orca-session-select','orca-session-review','orca-session-open-completed','orca-sessions-refresh'];
  data.shortcuts.push(...keys.map(id=>({id,label:id,icon:'🖥️'})));
  data.pages[0].widgets[0].options.ids=[keys[0],'Calendar'];
  await page.evaluate(value=>localStorage.setItem('pb-demo-config',JSON.stringify(value)),data);
  await page.reload();
  await page.locator('.sg-tile').last().click();
  await expect(page.locator('.sg-row')).toHaveCount(5);
  await expect(page.locator('.sg-picker .sg-results button')).toHaveCount(5);
  await expect(page.locator('.sg-row').last()).toContainText(keys[3]);
  await page.goto('/panel/');
  const grids=page.locator('.w-shortcuts');
  await expect(grids.first().locator('.key')).toHaveText([/orca-session-select/,/Calendar/]);
  await expect(grids.last().locator('.key')).toHaveCount(5);
  await expect(grids.last().locator('.key').last()).toHaveAttribute('data-id',keys[3]);
});

for (const fontScale of [100,200]) test('shortcut names fit a phone and six columns return on a tablet at '+fontScale+'%',async({page})=>{
  const labels=['캘린더','메일','메모','파일','브라우저','채팅'];
  await page.setViewportSize({width:417,height:597});
  // Layout must already fit when the first frame paints, even before ResizeObserver runs.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.deck-grid .key')) return;
      observer.disconnect();
      requestAnimationFrame(() => {
        window.firstRows = new Set([...document.querySelectorAll('.deck-grid .key')].map(el=>el.offsetTop)).size;
      });
    });
    observer.observe(document, {subtree:true,childList:true});
  });
  await page.addInitScript(data=>localStorage.setItem('pb-demo-config',JSON.stringify(data)),{
    night:{enabled:false},rules:[],display:{language:'ko',appearance:{fontScale}},
    shortcuts:labels.map((label,i)=>({id:'test'+i,label,icon:'📅',cmd:'builtin:keys'})),
    pages:[{id:'home',title:'Home',widgets:[{id:'grid',type:'shortcuts',x:0,y:3,w:12,h:3,options:{columns:6}}]}]
  });
  await page.goto('/panel/');
  const names=page.locator('.deck-grid .k-label');
  await expect.poll(()=>page.evaluate(()=>window.firstRows)).toBe(2);
  for (const [width,height,rows] of [[417,597,2],[375,812,2],[430,900,2],[1194,834,1],[760,360,1]]) {
    await page.setViewportSize({width,height});
    await expect(names).toHaveText(labels);
    await expect.poll(()=>names.evaluateAll(nodes=>new Set(nodes.map(n=>n.closest('.key').offsetTop)).size)).toBe(rows);
    expect(await names.evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1||n.scrollHeight>n.clientHeight+1).length)).toBe(0);
  }
});
