const {test,expect}=require('@playwright/test');

async function seed(page,types) {
  await page.addInitScript(()=>window.__demoOs='macos');
  await page.goto('/panel/style.css');
  await page.evaluate(types=>{
    const widgets=types.map((type,i)=>({type,id:'desk'+i,x:i*4,y:0,w:4,h:4,options:{orcaSwitch:true,grouped:true}}));
    localStorage.setItem('pb-demo-config',JSON.stringify({display:{language:'ko'},night:{enabled:false},
      pages:[{id:'home',title:'Home',widgets}],shortcuts:[
        {id:'orca-session-select',label:'Orca',cmd:'open'},
        {id:'open-folder',label:'파일',cmd:'open'},
        {id:'open-site',label:'검색',cmd:'https://example.org'},
      ]}));
  },types);
}

test('the US bell changes with DST and excludes Christmas and the Thanksgiving closure',async({page})=>{
  await seed(page,[]);
  await page.goto('/panel/');
  const actual=await page.evaluate(async()=>{
    const {nextBell}=await import('/panel/widgets/desk.js');
    return ['2026-12-24T15:00','2026-12-24T19:00','2027-07-06T12:00','2027-11-25T14:00','2029-01-01T12:00'].map(x=>{
      const b=nextBell(Date.parse(x+':00Z'));
      return b && [b.kind,new Date(b.at).toISOString().slice(0,16)];
    });
  });
  expect(actual).toEqual([['early','2026-12-24T18:00'],['opens','2026-12-28T14:30'],['opens','2027-07-06T13:30'],['opens','2027-11-26T14:30'],null]);
});

test('live cards switch to the lock state and the connection expands without posting commands', async({page})=>{
  await seed(page,['market-calendar','link-check','git-tree']);
  await page.goto('/panel/');
  await expect(page.locator('.w-git-tree')).toContainText('feature/preview');
  await expect(page.locator('.w-market-calendar')).toContainText('DEMO');
  const row=page.locator('.w-link-check .desk-body button');
  await row.click();
  await expect(row).toContainText('Orca');
  await page.evaluate(async()=>{
    const m=await import('/panel/main.js');
    // Keep the demo's next unlocked poll from replacing this simulated lock before the assertion.
    window.onAppPause(true);
    m.D.state.macSession={locked:true};m.emit('state');
  });
  await expect(page.locator('.w-git-tree')).not.toContainText('feature/preview');
});

test('an unsent draft survives closing and reopening without writing to the computer',async({page})=>{
  await seed(page,['note']);
  await page.goto('/panel/');
  await page.locator('.note-t').click();
  await page.locator('.note-ta').fill('draft ABC');
  await page.keyboard.press('Escape');
  await page.reload();
  await page.locator('.note-t').click();
  await expect(page.locator('.note-ta')).toHaveValue('draft ABC');
});

test('AI and Orca can share a card without guessing which sessions match',async({page})=>{
  await seed(page,['sessions','shortcuts']);
  await page.goto('/panel/');
  const tabs=page.locator('.w-sessions > .desk-tabs');
  await tabs.getByText('Orca').click();
  await expect(page.locator('.session-pane .work-cards')).toHaveCount(1);
  await tabs.getByText('AI').click();
  await expect(page.locator('.session-pane .work-cards')).toHaveCount(0);
  const keys=page.locator('.deck-grid .key');
  // The session tab can use the value-only selector, but it is not a standalone key.
  await expect(keys).toHaveCount(2);
  await expect(keys.locator('.k-label')).toHaveText(['파일','검색']);
  await page.locator('.w-shortcuts .desk-tabs button').last().click();
  await expect(keys).toHaveCount(1);
  await expect(keys.first()).toHaveAttribute('data-id','open-site');
});

test('Mac setup goes from a blank layout to an action, and back from the picker',async({page})=>{
  await page.setViewportSize({width:1280,height:840});
  await seed(page,[]);
  await page.goto('/settings/#pages');
  await page.locator('.first-widget').click();
  await expect(page.locator('#palSearch')).toBeFocused();
  await page.locator('[data-widget="clock"]').first().click();
  await expect(page.locator('#canvas .wb')).toHaveCount(1);
  await page.locator('.back-layout').click();
  await expect(page.locator('.add-here')).toBeFocused();
  await page.keyboard.press('Control+k');
  await page.locator('#idxFilter').fill('Git');
  await page.locator('#idxFilter').press('Enter');
  await expect(page.locator('#repoRoot')).toBeVisible();
  await page.goto('/settings/#shortcuts');
  await page.locator('#deck .add').click();
  await page.locator('.quick-type button').nth(1).click();
  await expect(page.locator('[data-focus=cmd]')).toHaveValue('https://');
});

test('on a small screen the layout and Add action are immediately reachable',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await seed(page,['stocks']);
  await page.goto('/settings/#pages');
  await expect(page.locator('.add-here')).toBeInViewport();
  await expect(page.locator('#canvas')).toBeInViewport();
  await page.locator('#mobileIndex').click();
  await expect(page.locator('#idxList')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
