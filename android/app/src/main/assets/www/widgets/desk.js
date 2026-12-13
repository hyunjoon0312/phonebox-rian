import { D, LOCALE, PREVIEW, agentClock, api, cfg, fmtHM, h, online, t, toast, transport, pairedPcs, store } from '../main.js';
import { W } from '../registry.js';

export const word = key => t('desk.' + key);
export const pcKey = () => pairedPcs().find(p=>p.active && transport() !== 'usb')?.id || D.state?.host || location.host;
export const pinnedApps = () => store.get('desk-pins:'+pcKey(), []);
export function togglePin({id,name}) {
  if (PREVIEW) return;
  const pins = pinnedApps(), remove = pins.some(p=>p.id===id);
  store.set('desk-pins:'+pcKey(),remove ? pins.filter(p=>p.id!==id) : [...pins,{id,name}]);
  window.dispatchEvent(new Event('desk-pins'));
  toast(name+' · '+word(remove?'unpin':'pin'));
}
export async function desktop(kind, id = '') {
  if (PREVIEW || !online || D.state?.macSession?.locked) return;
  try {
    const result = await api('/desk/open?kind=' + kind + '&id=' + encodeURIComponent(id), 'POST');
    if (!result?.ok) throw Error();
    return true;
  } catch { toast(word('failed'), 'err'); }
}

// NYSE cash equities, https://www.nyse.com/markets/hours-calendars
// Stop at the published horizon. Never extrapolate holidays into a new year.
const closed = new Set([
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
  '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04','2028-09-04','2028-11-23','2028-12-25',
]);
const short = new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
const localTime = ms => new Date(ms).toLocaleString(LOCALE,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const nyHour = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit'});
const seoul = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function nextBell(now) {
  const day = 86400000;
  for (let d = Math.floor(now/day)*day; d < now + 9*day; d += day) {
    const date = new Date(d), key = date.toISOString().slice(0,10);
    if (key < '2026-01-01' || key > '2028-12-31') return null;
    if ([6,0].includes(date.getUTCDay()) || closed.has(key)) continue;
    const midnight = d + (12 - Number(nyHour.format(d + day/2))) * 3600000;
    const opens = midnight + 9.5 * 3600000, end = midnight + (short.has(key) ? 13 : 16) * 3600000;
    if (now < opens) return {at:opens, kind:'opens'};
    if (now < end) return {at:end, kind:short.has(key)?'early':'closes'};
  }
  return null;
}

function action(text, run) {
  const b = h('button','desk-item',text);
  b.type='button';
  b.onclick = run;
  return b;
}
function tile(type, service, interval, render) {
  W[type] = { needs: ['tick','state','push'], create(box, {w,at=w}) {
    const ping = service === 'ping';
    const body = h('div','desk-body'), refresh = action('↻', () => load(true));
    refresh.setAttribute('aria-label',t('s.work.refresh'));
    const head = h('strong',null,word(service === 'git' ? 'repo' : service));
    box.append(h('div','desk-head',head,refresh),body);
    box.classList.add('desk-tile');
    let data, failed, stamp, latency, next=0, busy=false, gone=false, previous, expanded=false;
    async function load(expand) {
      if (busy || gone || (!ping && (!online || D.state?.macSession?.locked))) return;
      if (expand) expanded = true;
      busy = refresh.disabled = true;
      const start = performance.now();
      try {
        const r = await api('/desk/'+service,'GET',service==='market'?15000:6500);
        if (ping && !r?.at) throw Error();
        latency = Math.round(performance.now()-start);
        stamp = agentClock();
        data = r;
        failed = false;
      } catch { failed = true; data = null; latency = null; }
      next = Date.now()+interval;
      busy = refresh.disabled = false;
      if (!gone) update();
    }
    function update() {
      const locked = !!D.state?.macSession?.locked;
      if (Date.now() >= next) load(false);
      const link = D.push?.['orca-sessions']?.data;
      const orca = link?.ok && Math.abs(agentClock()-link.updatedAt)<25000;
      const state = {data,failed,latency,stamp,expanded,orca,active:online,compact:at.h<2||at.w<3,via:transport(),locked};
      const signature = JSON.stringify([state,Math.floor(agentClock()/60000)]);
      if (signature === previous) return;
      previous = signature;
      const reason = locked ? 'locked' : !online ? 'offline' : failed ? 'expired' : '';
      const focused = [...body.children].indexOf(document.activeElement), scroll = body.scrollTop;
      body.replaceChildren();
      if (locked || (!ping && reason)) body.textContent = t('s.work.'+reason);
      else if (!ping && !data) body.textContent = t('w.loading');
      else render(body, state, () => { expanded = !expanded; update(); });
      body.scrollTop = scroll;
      if (focused >= 0) body.children[focused]?.focus({preventScroll:true});
    }
    update();
    return {update,destroy(){gone=true;}};
  }};
}

tile('git-tree','git',15000,(body,{data})=>{
  if (data.error) { body.textContent = word(data.error); return; }
  const comparison = data.ahead == null ? word('track') : '↑ '+data.ahead+'   ↓ '+data.behind;
  const last = data.fetched ? localTime(data.fetched) : '—';
  body.append(action([h('strong',null,data.branch),h('span',null,word('changes')+' '+data.changes+' · '+comparison),
    h('small',null,word('last')+' '+last+(data.fetched && agentClock()-data.fetched>86400000?' · '+word('old'):''))],()=>desktop('git')));
});
tile('market-calendar','market',1800000,(body,{data})=>{
  const now = agentClock(), bell = nextBell(now);
  if (bell) {
    const minutes = Math.ceil((bell.at-now)/60000);
    const duration = (minutes>=60?Math.floor(minutes/60)+word('hours')+' ':'')+(minutes%60)+word('mins');
    body.append(action([h('strong',null,word(bell.kind)+' · '+seoul.format(bell.at)),h('span',null,'T− '+duration)],()=>desktop('market')));
  } else body.append(action(word('source'),()=>desktop('market')));
  if (!data.events?.length) body.append(h('small',null,word(data.error||'none')));
  for (const item of data.events || []) body.append(action([h('strong',null,item.symbol+' · '+item.day),h('small',null,word('estimate'))],()=>desktop('earnings',item.symbol)));
  if (data.updated) body.append(h('small',null,'Alpha Vantage · '+localTime(data.updated)));
});
tile('link-check','ping',15000,(body,{data,failed,stamp,latency,orca,active,via,expanded,compact},toggle)=>{
  const name = data?.host || D.state?.host || word('agent');
  const ok = active && !failed && !!stamp && agentClock()-stamp<30000;
  const link = via==='usb'?'USB':via==='wifi'?'Wi-Fi':via||'—';
  const summary = (ok ? latency+' ms' : failed || !active ? word('off') : '—');
  const main = action([h('strong',null,(compact && !expanded ? link : name+' · '+link)+' · '+summary)],toggle);
  main.setAttribute('aria-expanded', String(expanded));
  if (!compact || expanded) main.append(h('small',null,word('lastReply')+' '+(stamp ? fmtHM(new Date(stamp)) : '—')));
  if (expanded) main.append(h('span',null,word('panel')+' ✓ · '+name+' '+word(ok?'ok':'off')+' · Orca '+
    (!cfg.shortcuts?.some(s=>s.id==='orca-session-select')?'—':word(ok&&orca?'ok':'off'))));
  body.append(main);
});
