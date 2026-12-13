import { API, D, PREVIEW, api, cfg, cfgVersion, h, icon, loadConfig, online, rich, t, toast } from '../main.js';
import { pcKey } from './desk.js';

const text = (key, vars) => t('gridEdit.' + key, vars);
function button(label, content, click) {
  const b = h('button', null, content);
  b.type = 'button';
  b.setAttribute('aria-label',label);
  b.title = label;
  b.onclick = click;
  return b;
}

// This is a draft, deliberately independent of keyButton (which can run a command on a long press).
export function gridEditor(page, w, selected, columns) {
  let overlay, origin;
  const trigger = button(text('edit'), icon('plus'), open);
  trigger.className = 'grid-edit';
  trigger.setAttribute('aria-haspopup', 'dialog');
  function close() {
    overlay?.remove();
    overlay = null;
    if (trigger.isConnected) trigger.focus({preventScroll:true});
  }
  function sync() {
    trigger.disabled = PREVIEW || !online || !!D.state?.macSession?.locked;
    if (overlay && (trigger.disabled || pcKey() !== origin || !trigger.isConnected)) close();
  }
  function open() {
    if (trigger.disabled || overlay) return;
    origin = pcKey();
    const version = cfgVersion;
    const all = cfg.shortcuts || [];
    const draft = [...selected];
    let width = columns, mode = '', busy = false, apps, loading = false, dirty = false;
    const cancel = button(text('cancel'), text('cancel'),close);
    const save = button(text('save'), text('save'),commit);
    const heading = h('h2',null,text('title'));
    const header = h('div','grid-head',cancel,heading,save);
    const modes = ['arrange','pick','web'];
    if (D.state?.os === 'macos') modes.push('app');
    const tabs = h('div','grid-modes',modes.map(key=>{
      const b = button(text(key),text(key),()=>show(key));
      b.dataset.mode=key;
      return b;
    }));
    const panel = h('div','grid-picker');
    const status = h('div','grid-feedback');
    status.setAttribute('role','status');
    const dialog = h('div','grid-dialog',header,tabs,panel,status);
    dialog.setAttribute('role','dialog');
    dialog.setAttribute('aria-modal','true');
    dialog.setAttribute('aria-label',text('title'));
    const back = overlay = h('div','session-backdrop grid-shade',dialog);
    const alive = () => overlay === back && origin === pcKey() && online && !D.state?.macSession?.locked;
    back.onclick = e=>{ if (e.target===back) close(); };
    back.onkeydown = e=>{
      if (e.key==='Escape') return;
      e.stopPropagation();
      if (e.key!=='Tab') return;
      const controls = [...dialog.querySelectorAll('button:enabled,input:enabled,select:enabled')].filter(b=>b.getClientRects().length);
      const first=controls[0], last=controls[controls.length-1];
      if ((e.shiftKey && e.target===first) || (!e.shiftKey && e.target===last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    function message(value='') {
      status.textContent=value;
      status.hidden=!value;
      save.disabled=!dirty || busy;
    }
    function face(s) {
      const pic = h('span','grid-face',s.icon ? rich(s.icon) : s.app ? null : icon('globe'));
      if (s.app || s.iconRev != null) {
        const img=h('img');
        img.alt='';
        img.loading='lazy';
        img.onerror=()=>img.remove();
        img.onload=()=>{ for (const child of [...pic.childNodes]) if (child!==img) child.remove(); };
        pic.append(img);
        img.src=API+(s.app?'/apps/icon?id='+encodeURIComponent(s.app)
          :'/shortcuts/icon?id='+encodeURIComponent(s.id)+'&v='+encodeURIComponent(s.iconRev));
      }
      return pic;
    }
    const name = s=>s.label || s.id;
    const rows = h('div','grid-arrange');
    const count = h('span');
    const select = h('select');
    select.setAttribute('aria-label',text('columns'));
    for(let n=1;n<=8;n++) select.append(new Option(text('cols',{n}),n));
    select.value=width;
    select.onchange=()=>{width=Number(select.value);dirty=true;message();};
    function arrange() {
      count.textContent=text('count',{n:draft.length});
      rows.replaceChildren(...draft.map((s,i)=>{
        function move(to,action) {
          if (busy || to<0 || to>=draft.length || to===i) return;
          draft.splice(i,1);
          draft.splice(to,0,s);
          dirty=true;
          arrange();
          const next=rows.children[to].querySelector('.'+action);
          (next.disabled || action==='grid-grip' ? rows.children[to].querySelector('button:enabled') : next).focus();
          message(text('moved',{name:name(s),n:to+1}));
        }
        const grip=h('span','grid-grip',h('i'),i+1);
        grip.setAttribute('aria-hidden','true');
        const label=h('span','grid-name',name(s));
        const up=button(text('up')+' · '+name(s),icon('arrow-up'),()=>move(i-1,'grid-up'));
        const down=button(text('down')+' · '+name(s),icon('arrow-up'),()=>move(i+1,'grid-down'));
        up.className='grid-up'; down.className='grid-down';
        up.disabled=!i; down.disabled=i===draft.length-1;
        const remove=button(text('remove')+' · '+name(s),icon('x'),()=>{
          draft.splice(i,1);
          dirty=true;
          arrange();
          message(text('removed',{name:name(s)}));
          (rows.children[Math.min(i,draft.length-1)]?.lastElementChild || tabs.children[1]).focus();
        });
        const row=h('div','grid-row',grip,face(s),label,up,down,remove);
        // Only the numbered handle captures a drag. A swipe on the title scrolls the list.
        let target;
        grip.onpointerdown=e=>{
          if (!e.isPrimary || e.button!==0) return;
          grip.setPointerCapture(e.pointerId);
          row.classList.add('moving');
        };
        grip.onpointermove=e=>{
          if (!grip.hasPointerCapture(e.pointerId)) return;
          const rect=rows.getBoundingClientRect();
          if (e.clientY<rect.top+24) rows.scrollTop-=12;
          if (e.clientY>rect.bottom-24) rows.scrollTop+=12;
          target?.classList.remove('destination');
          target=document.elementFromPoint(e.clientX,e.clientY)?.closest('.grid-row');
          if (!rows.contains(target)) target=null;
          target?.classList.add('destination');
        };
        grip.onlostpointercapture=()=>{
          row.classList.remove('moving');
          target?.classList.remove('destination');
          target=null;
        };
        grip.onpointerup=()=>{ if (target) move([...rows.children].indexOf(target),'grid-grip'); };
        return row;
      }));
      if (!draft.length) rows.append(h('p',null,text('empty')));
    }
    const search=h('input');
    search.type='search';
    search.placeholder=text('search');
    search.setAttribute('aria-label',search.placeholder);
    const choices=h('div','grid-choices');
    function choose() {
      const query=search.value.trim().toLowerCase();
      const options=mode==='app'?apps:all;
      if (!options) return;
      choices.replaceChildren(...options.filter(s=>name(s).toLowerCase().includes(query)).map(s=>{
        const added=draft.some(k=>s.id ? k.id===s.id : k.app===s.app);
        const add=button((added?text('added'):text('add'))+' · '+name(s),
          [face(s),h('span','grid-name',name(s)),icon(added?'check':'plus')],()=>{
            draft.push(s);
            dirty=true;
            message(text('included',{name:name(s),n:draft.length}));
            add.disabled=true;
            add.lastElementChild.replaceWith(icon('check'));
            add.title=text('added')+' · '+name(s);
            add.setAttribute('aria-label',add.title);
          });
        add.disabled=added;
        return add;
      }));
      if (!choices.childElementCount) choices.append(h('p',null,text(query?'noMatch':'none')));
    }
    search.oninput=choose;
    async function loadApps() {
      if (loading) return;
      loading=true;
      try {
        const result=await api('/apps','GET',8000);
        if (!Array.isArray(result?.apps) || !result.supported) throw Error();
        apps=result.apps.map(a=>({app:a.id,label:a.name}));
        if (alive() && mode==='app') choose();
      } catch {
        if (alive() && mode==='app') choices.replaceChildren(button(text('retry'),text('retry'),()=>show('app')));
      } finally { loading=false; }
    }
    const url=h('input'), title=h('input');
    url.type='url'; url.placeholder='https://example.com'; url.maxLength=1500; url.autocomplete='off';
    title.placeholder=text('optional'); title.maxLength=60;
    const web=h('form','grid-web',h('label',null,text('address'),url),h('label',null,text('name'),title),
      h('p',null,text('favicon')),h('button',null,text('add')));
    web.noValidate=true;
    web.onsubmit=e=>{
      e.preventDefault();
      let site;
      try {
        const value=url.value.trim();
        if (!value || /[\\\s]/.test(value)) throw Error();
        site=new URL(/^[a-z][a-z0-9+.-]*:/i.test(value)?value:'https://'+value);
        if (site.protocol!=='https:' || site.username || site.password || site.port || !site.hostname.includes('.') ||
            site.hostname.endsWith('.local') || site.href.length>1500) throw Error();
      } catch { message(text('badSite')); url.focus(); return; }
      if (draft.some(s=>s.url===site.href)) { message(text('duplicate')); return; }
      const label=title.value.trim() || site.hostname.slice(0,60);
      draft.push({url:site.href,label,icon:'🌐'});
      url.value=title.value='';
      dirty=true;
      show('arrange');
      rows.scrollTop=rows.scrollHeight;
      message(text('included',{name:label,n:draft.length}));
    };
    function show(next) {
      mode=next;
      for (const b of tabs.children) b.setAttribute('aria-pressed',String(b.dataset.mode===next));
      message();
      if (mode==='arrange') {
        panel.replaceChildren(h('div','grid-columns',count,select),rows);
        arrange();
      } else if (mode==='web') panel.replaceChildren(web);
      else {
        search.value='';
        panel.replaceChildren(search,choices);
        if (mode==='app' && !apps) { choices.replaceChildren(h('p',null,text('loading'))); loadApps(); }
        else choose();
      }
    }
    async function commit() {
      if (busy || !dirty || !alive()) return;
      const items=draft.map(s=>s.id?{id:s.id}:s.app?{app:s.app}:{url:s.url,label:s.label});
      const path='/widget/'+encodeURIComponent(page.id)+'/'+encodeURIComponent(w.id)+'/shortcuts?version='+
        encodeURIComponent(version??'')+'&columns='+width+'&items='+encodeURIComponent(JSON.stringify(items));
      if (path.length>7400) { message(text('tooLong')); return; }
      busy=true;
      panel.inert=tabs.inert=true;
      message(text('saving'));
      try {
        const result=await api(path,'POST',10000);
        if (result?.version==null) throw Error();
        if (alive()) { close(); toast(text('saved')); }
        if (origin===pcKey()) await loadConfig();
      } catch (err) {
        if (!alive()) return;
        if (err.status===409) { close(); toast(text('conflict'),'err'); await loadConfig(); return; }
        busy=false;
        panel.inert=tabs.inert=false;
        message(text(err.status===403?'locked':err.status===400?'refused':'failed'));
      }
    }
    document.body.append(back);
    show(draft.length?'arrange':'pick');
    cancel.focus({preventScroll:true});
  }
  sync();
  return {trigger,sync,destroy(){overlay?.remove();overlay=null;}};
}
