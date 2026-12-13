import { W } from '../registry.js';
import { desktop, pcKey } from './desk.js';
import { deckState } from './controls.js';
import { store, D, PREVIEW, agentClock, ago, api, bridge, cfg, gotoPageRef, h, haptic, icon, online, pages, t, toast } from '../main.js';

const label = (key, vars) => t('s.work.' + key, vars);
const hasCommand = id => cfg.shortcuts?.some(s => s.id === id);
const validId = id => Number.isInteger(id) && id > 0 && id <= 4294967295;
const snapshot = () => D.push?.['orca-sessions']?.data;
const receipt = () => D.push?.['orca-session-result']?.data;
const current = data => data?.ok === true && !data.disabled && Array.isArray(data.sessions) &&
  Number.isFinite(data.updatedAt) && Math.abs(agentClock() - data.updatedAt) < 25000;
const rank = { input: 0, failed: 1, ci: 1, done: 2, running: 3, recent: 4, closed: 5 };
const byPriority = (a, b) => rank[a.kind] - rank[b.kind] || b.when - a.when;

// Match the Orca page. Alerts have a separate order so a prompt still comes first.
function bySession(a, b) {
  const x = a.orca, y = b.orca;
  if (!!x.reviewPending !== !!y.reviewPending) return x.reviewPending ? -1 : 1;
  if (x.reviewPending || a.history) return b.when - a.when || x.id - y.id;
  const order = { blocked: 0, waiting: 1, working: 2, done: 4 };
  return (order[x.state] ?? 3) - (order[y.state] ?? 3) ||
    (a.kind === 'recent' && b.kind === 'recent' ? b.when - a.when : 0) ||
    (x.project || '').localeCompare(y.project || '','ko') || x.id - y.id;
}

function orcaRows(data) {
  return data.sessions.filter(s => validId(s?.id)).map(s => {
    const history = !s.reviewPending && !['working','waiting','blocked'].includes(s.state) && !s.recentlyUsed;
    const workspace = s.workspace && s.workspace !== 'master' && s.workspace !== s.project ? s.workspace : '';
    const kind = s.canOpen === false ? 'closed' : ['waiting', 'blocked'].includes(s.state) ? 'input'
      : s.reviewPending ? 'done' : s.state === 'working' ? 'running' : history ? 'past' : 'recent';
    return { kind, key: ['orca', s.id, kind, s.reviewId || s.updatedAt].join('/'), orca: s,
      title: s.title || s.project || s.agent || 'Orca', sub: [[s.project, workspace].filter(Boolean).join(' / '), s.agent].filter(Boolean).join(' · '),
      history, when: (s.reviewPending && s.completedAt) || (!history && s.lastActivityAt) || s.updatedAt || 0 };
  });
}

function button(text, content, click) {
  const b = h('button', null, content);
  b.type = 'button';
  b.setAttribute('aria-label', text);
  b.title = text;
  b.onclick = click;
  return b;
}

export function registerWorkCards(sessionDetails) {
  W['orca-sessions'] = { needs: ['push', 'state', 'tick'], create: (box, ctx) => create(box, ctx, false) };
  W['work-alert'] = { needs: ['push', 'state', 'work', 'tick'], create: (box, ctx) => create(box, ctx, true) };

  function create(box, { w, at = w, attention }, alerts) {
    const compact = alerts || at.w < 4 || at.h < 3;
    const root = h('div', 'work-cards' + (compact ? ' compact' : ''));
    root.classList.add(alerts ? 'work-notice' : 'orca-widget');
    const list = h('div', 'work-rows');
    const details = alerts ? sessionDetails() : null;
    // Keep acknowledgements on this panel. Store identifiers as digests, not session titles or repo names.
    const digest = text => Array.from(text).reduce((n,c)=>Math.imul(n^c.charCodeAt(0),16777619),2166136261).toString(36);
    const scope = () => 'desk-seen:'+pcKey();
    let savedFor, dismissed, tasks = [], loading = false, nextCheck = 0;
    function readSeen() {
      if (savedFor===scope()) return;
      if (savedFor) closeQueue();
      savedFor=scope();
      dismissed=new Set(PREVIEW ? [] : store.get(savedFor,[]));
    }
    function dismiss(...items) {
      readSeen();
      for (const item of items) dismissed.add(digest(item.key));
      saveSeen();
    }
    function saveSeen() {
      // Preserve a large batch for this visit, but keep storage bounded.
      const keep = [...dismissed].slice(-100);
      if (!PREVIEW) store.set(savedFor,keep);
      draw();
      if (!PREVIEW) window.dispatchEvent(new CustomEvent('phonebox-work-seen', {detail:root}));
    }
    function onSeen(event) {
      if (event.detail === root) return;
      dismissed = new Set(store.get(scope(), []));
      undo = [];
      draw();
    }
    if (alerts) window.addEventListener('phonebox-work-seen',onSeen);
    async function checkTasks() {
      if (!alerts || loading || PREVIEW || !online || D.state?.macSession?.locked || Date.now()<nextCheck) return;
      if (!pages.some(p=>p.widgets?.some(w=>w.type==='task-runner'))) return;
      loading=true;
      try { tasks=(await deckState()).actions?.filter(a=>a.kind==='task' && /^(Failed|Timed out)/.test(a.state))||[]; }
      catch { tasks=[]; }
      finally { loading=false; nextCheck=Date.now()+5000; }
      if (!gone) draw();
    }
    let history = false, query = '', pending = null, timer, signature, gone = false;
    let lastData, cachedRows = [];
    const search = h('input');
    search.type = 'search';
    search.placeholder = label('search');
    search.setAttribute('aria-label', search.placeholder);
    search.oninput = () => { query = search.value.trim().toLowerCase(); list.scrollTop = 0; draw(); };
    const tabs = ['active', 'history'].map((key, i) => button(label(key), label(key), () => {
      history = !!i;
      list.scrollTop = 0;
      draw();
    }));
    const refresh = button(label('refresh'), icon('rotate-ccw'), () => request('orca-sessions-refresh'));
    let previous;
    const reopen = button(label('reopen'), [icon('arrow-left'), h('span', null, label('previous'))], () => previous && activate(previous));
    reopen.className = 'orca-previous';
    const page = () => pages.find(p => p.widgets?.some(w => w.id === 'orca-session-list' && w.options?.orcaControl));
    const expand = button(label('page'), icon('external-link'), () => {
      const target = page();
      if (target && !PREVIEW && !D.state?.macSession?.locked) gotoPageRef(target.id);
    });
    expand.className = 'orca-page';
    if (!compact) root.append(h('div', 'work-tools', tabs, search, reopen, refresh, expand));
    else if (!alerts) root.append(expand);
    root.append(list);
    box.append(root);

    // Render according to the actual space, including portrait reflow and stacked widgets.
    let queue = [], sheet = null, filter = 'all', undo = [], size = { width: 0, height: 0 };
    const resize = (alerts || compact) && typeof ResizeObserver === 'function' ? new ResizeObserver(([entry]) => {
      if (gone) return;
      size = entry.contentRect;
      draw();
    }) : null;
    resize?.observe(list);

    function choose(item) {
      if (pending || !queue.includes(item)) return;
      if (!item.orca) closeQueue();
      activate(item);
    }

    function group(item) { return item.kind === 'ci' ? 'failed' : item.kind; }
    function isOpening(item) {
      return pending && item.orca && pending.value === (pending.id === 'orca-session-open-completed' ? item.orca.reviewId : item.orca.id);
    }
    function stateIcon(item) {
      return icon(isOpening(item) ? 'hourglass' : { input: 'message-square', done: 'circle-check', failed: 'warn' }[group(item)]);
    }
    function age(item) {
      const time = Number(item.when);
      return time > 0 && Number.isFinite(time) ? ago(Date.now() + time - agentClock()) : '';
    }
    function queueRow(item, expanded) {
      const status = label(isOpening(item) ? 'opening' : item.kind);
      const source = item.sub || (item.orca ? 'Orca' : '');
      const elapsed = age(item);
      const name = [status, item.title, source, elapsed, item.orca ? label('open') : label('details')].filter(Boolean).join(' · ');
      const meta = [source, elapsed].filter(Boolean).join(' · ');
      const key = button(name, [
        h('span', 'queue-state', stateIcon(item), h('span', null, status)),
        h('span', 'queue-copy', h('strong', null, item.title), meta && h('small', null, meta)),
        !expanded && icon('chevron-right', 'queue-go')
      ], () => choose(item));
      key.disabled = !!pending || PREVIEW;
      const line = h('div', 'queue-row ' + group(item), key);
      line.dataset.key = item.key;
      if (expanded) {
        const remove = button(label('dismiss') + ' · ' + item.title, icon('x'), () => dismiss(item));
        remove.disabled = !!pending;
        line.append(remove);
      }
      return line;
    }

    function preview(items, slots, density) {
      const more = items.length - slots;
      const count = label('count', { n: items.length });
      const heading = h('span', 'queue-heading', icon('bell'), count);
      const parts = [heading], descriptions = [];
      if (!slots) {
        const counts = h('span', 'queue-counts');
        for (const kind of ['input', 'failed', 'done']) {
          const n = items.filter(item => group(item) === kind).length;
          if (n) descriptions.push(label(kind) + ' ' + n);
          if (n) counts.append(h('span', kind, stateIcon({kind}), h('span', null, label(kind)), h('b', null, n)));
        }
        parts.push(counts);
      } else if (more > 0) parts.push(h('span', 'queue-more', label('more', {n:more})));
      parts.push(icon('chevron-right', 'queue-go'));
      const summary = label('showAll') + ' · ' + count;
      const open = button(summary + (!slots ? ' · ' + descriptions.join(' · ') : ''), parts, openQueue);
      open.className = slots ? 'queue-bar' : 'queue-summary';
      open.disabled = PREVIEW;
      open.setAttribute('aria-haspopup', 'dialog');
      const rows = items.slice(0, slots).map(item => queueRow(item, false));
      return h('div', 'queue-preview' + density, open, rows);
    }

    function closeQueue() {
      if (!sheet) return;
      const { backdrop } = sheet;
      sheet = null;
      undo = [];
      backdrop.remove();
      if (!gone) list.querySelector('button')?.focus({preventScroll:true});
    }

    function openQueue() {
      if (PREVIEW || sheet || !online || D.state?.macSession?.locked || !queue.length) return;
      filter = 'all';
      const close = button(label('close'), icon('x'), closeQueue);
      const heading = h('h2');
      const tabs = ['all','input','failed','done'].map(kind => {
        const tab = button(label(kind), '', () => {
          filter = kind;
          sheet.rows.scrollTop = 0;
          paintQueue();
        });
        tab.dataset.kind = kind;
        return tab;
      });
      const rows = h('div', 'queue-list');
      const clear = button(label('clear'), label('clear'), () => {
        if (pending) return;
        if (undo.length) {
          undo.forEach(key => dismissed.delete(key));
          undo = [];
          saveSeen();
        } else {
          const completed = queue.filter(item => item.kind === 'done');
          undo = completed.map(item => digest(item.key));
          dismiss(...completed);
        }
        (footer.hidden ? close : clear).focus({preventScroll:true});
      });
      const footer = h('div', 'queue-foot', h('span', null, label('local')), clear);
      const dialog = h('div', 'queue-dialog', h('div','queue-top', heading, close),
        h('div', 'queue-tabs', tabs), rows, footer);
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', label('title'));
      const backdrop = h('div', 'session-backdrop queue-backdrop', dialog);
      backdrop.onclick = e => { if (e.target === backdrop) closeQueue(); };
      backdrop.onkeydown = e => {
        if (e.key === 'Escape') return; // the panel's shared Back/Escape handler closes session-backdrop
        e.stopPropagation();
        if (e.key !== 'Tab') return;
        const buttons = [...dialog.querySelectorAll('button:enabled')].filter(b => b.getClientRects().length);
        const first = buttons[0], last = buttons[buttons.length-1];
        if (e.shiftKey && e.target === first || !e.shiftKey && e.target === last) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      };
      sheet = {backdrop, heading, tabs, rows, footer, clear, close};
      document.body.append(backdrop);
      paintQueue();
      close.focus({preventScroll:true});
    }

    function paintQueue() {
      if (!sheet) return;
      const {heading,tabs,rows,footer,clear,close} = sheet;
      heading.textContent = label('count', {n:queue.length});
      const counts = {all:queue.length, input:0, failed:0, done:0};
      for (const item of queue) counts[group(item)]++;
      for (const tab of tabs) {
        const kind = tab.dataset.kind;
        const text = label(kind === 'all' ? kind : 'filter' + kind);
        tab.replaceChildren(text, h('b', null, counts[kind]));
        tab.setAttribute('aria-label', text + ' ' + counts[kind]);
        tab.setAttribute('aria-pressed', String(kind === filter));
      }
      const visible = queue.filter(item => filter === 'all' || group(item) === filter);
      const focused = document.activeElement;
      const old = focused?.closest('.queue-row');
      const index = [...rows.children].indexOf(old);
      const top = rows.scrollTop;
      const children = visible.map(item => queueRow(item, true));
      if (!children.length) {
        const empty = h('p', 'queue-empty', label(queue.length ? 'noMatchFilter' : 'quiet'));
        empty.setAttribute('role', 'status');
        children.push(empty);
      }
      rows.setAttribute('aria-busy', String(!!pending));
      rows.replaceChildren(...children);
      rows.scrollTop = top;
      footer.hidden = !undo.length && (!counts.done || !['all','done'].includes(filter));
      clear.textContent = undo.length ? label('undo') : label('clear') + ' ' + counts.done;
      clear.setAttribute('aria-label', clear.textContent);
      clear.disabled = !!pending;
      if (index >= 0) {
        const target = children.find(el => el.dataset.key === old.dataset.key) || children[Math.min(index,children.length-1)];
        const next = target?.children[old.lastElementChild === focused ? 1 : 0];
        (next && !next.disabled ? next : close).focus({preventScroll:true});
      } else if (focused === clear && footer.hidden) close.focus();
    }

    function finish(message) {
      if (gone || !pending) return;
      clearTimeout(timer);
      const reviewed = !message && alerts && pending.id === 'orca-session-open-completed' &&
        queue.find(item => item.orca?.reviewId === pending.value && item.kind === 'done');
      pending = null;
      if (message) toast(message, 'err');
      else closeQueue();
      if (reviewed) dismiss(reviewed);
      else draw();
    }

    // One request per tap. The adapter verifies the exact completion token before
    // focusing and acknowledging. A timeout never schedules a second focus.
    function request(id, value) {
      if (PREVIEW || pending || !online || D.state?.macSession?.locked || !hasCommand(id)) return;
      if (value != null && (!current(snapshot()) || !validId(value))) return;
      haptic();
      const ticket = pending = { id, value, after: receipt()?.at || 0, stamp: snapshot()?.updatedAt };
      timer = setTimeout(() => finish(label('slow')), 12000);
      draw();
      const path = '/run/' + id + (value == null ? '' : '?value=' + value);
      api(path, 'POST', 10000).then(result => {
        if (ticket === pending && result?.ok === false) finish(label('slow'));
      }).catch(() => { if (ticket === pending) finish(label('slow')); });
    }

    function sync() {
      checkTasks();
      if (pending) {
        const result = receipt();
        if (pending.value == null) {
          if (current(snapshot()) && snapshot().updatedAt !== pending.stamp) return finish();
        } else if (result?.at > pending.after && (pending.id === 'orca-session-open-completed'
          ? result.reviewId === pending.value : !result.reviewId && result.id === pending.value)) {
          return finish(!result.ok ? result.message || label('slow') : result.reviewId && !result.reviewed ? label('unread') : '');
        }
      }
      draw();
    }

    function nextAlerts(rows) {
      const items = rows.filter(r => ['input', 'done'].includes(r.kind));
      for (const s of D.work?.sessions || []) {
        if (!s.id || s.recent === false) continue;
        const kind = s.status === 'waiting' ? 'input' : s.status === 'failed' ? 'failed'
          : s.status === 'completed' && s.since > agentClock() - 900000 ? 'done' : null;
        if (!kind) continue;
        items.push({ kind, key: [s.tool, s.id, kind, s.since].join('/'), title: details.titleOf(s) || s.tool,
          sub: [details.folderOf(s), details.toolTitle(s.tool)].filter(Boolean).join(' · '), session: s, when: s.since || 0 });
      }
      const gh = D.work?.github;
      if (!gh?.error) for (const pr of gh?.myPrs || []) {
        if (!['FAILURE', 'ERROR'].includes(pr.ci) || !pr.repo || !pr.number) continue;
        const ref = pr.repo + '#' + pr.number;
        items.push({ kind: 'ci', key: ref + '/' + pr.updated, title: pr.title || ref, sub: ref, pr, when: pr.updated || 0 });
      }
      for (const task of tasks) items.push({kind:'failed',key:'task/'+task.id+'/'+task.startedAt,
        title:task.name,sub:task.state,when:task.startedAt,task});
      readSeen();
      return items.filter(item => !dismissed.has(digest(item.key))).sort(byPriority);
    }

    function activate(item) {
      if (pending || !online || D.state?.macSession?.locked) return;
      if (item.orca) {
        const s = item.orca;
        if (s.canOpen === false) return;
        if (!current(snapshot())) { draw(); return; }
        return item.kind === 'done' && validId(s.reviewId) && hasCommand('orca-session-open-completed')
          ? request('orca-session-open-completed', s.reviewId) : request('orca-session-select', s.id);
      }
      if (item.task || (item.pr && D.state?.os==='macos')) {
        desktop(item.task?'log':'pr',item.task?.id||item.sub).then(ok=>{if(ok&&!gone) dismiss(item);});
        return;
      }
      if (item.session) {
        const live = D.work?.sessions?.find(s => s.id === item.session.id && s.tool === item.session.tool);
        if (live) {
          details.openDetails(live);
          if (item.kind==='done') dismiss(item);
        }
      } else if (item.pr) {
        if (bridge?.openGitHubPullRequest && !PREVIEW) bridge.openGitHubPullRequest(item.pr.repo, item.pr.number);
        else {
          const page = pages.find(p => p.widgets?.some(w => w.type === 'github'));
          if (page) gotoPageRef(page.id);
          else toast(item.sub);
        }
      }
    }

    function sessionCard(item, currentId) {
      const busy = isOpening(item);
      const selected = currentId === item.orca.id;
      const status = label(busy ? 'opening' : item.kind);
      const elapsed = age(item);
      const closed = item.kind === 'closed';
      const name = [selected && label('selected'), item.sub, status, item.title, elapsed, !closed && label('open')].filter(Boolean);
      const key = button(name.join(' · '), [
        h('span', 'orca-line', h('span', 'work-meta', item.sub || 'Orca'), h('span', 'work-status', status)),
        h('strong', null, item.title),
        (selected || elapsed) && h('span','orca-extra',selected && h('span',null,label('selected')),elapsed)
      ], () => activate(item));
      key.disabled = !!pending || closed || PREVIEW;
      key.setAttribute('aria-busy', String(!!busy));
      if (selected) key.setAttribute('aria-current','true');
      const line = h('div', 'work-entry ' + item.kind, key);
      line.dataset.key = String(item.orca.id);
      return line;
    }

    function draw() {
      const data = snapshot(), locked = D.state?.macSession?.locked;
      const ready = hasCommand('orca-session-select') && !data?.disabled;
      const valid = ready && current(data);
      const reason = locked ? 'locked' : !online ? 'offline' : !ready ? 'setup' : !valid ? 'expired' : '';
      if (locked || !online) { closeQueue(); details?.close(); }
      else details?.sync(D.work?.sessions || []);
      // State ticks also carry lock/connectivity changes. Avoid repeatedly sorting or rebuilding
      // an unchanged Orca snapshot when other computer statistics update.
      const visible = valid && !locked && online ? data : null;
      if (visible !== lastData) {
        lastData = visible;
        cachedRows = visible ? orcaRows(visible) : [];
      }
      const rows = cachedRows;
      if (!alerts && locked && search.value) search.value = query = '';
      const matches = !alerts && query ? rows.filter(r => [r.title, r.sub, r.orca.workspace].join(' ').toLowerCase().includes(query)) : rows;
      const items = locked || !online ? [] : alerts ? nextAlerts(rows) : matches.filter(r => r.history === history).sort(bySession);
      const other = matches.length - items.length;
      const nav = visible?.navigation || {};
      const hasPage = !alerts && !!page() && !locked && online;
      previous = !alerts && nav.previousId !== nav.currentId &&
        rows.find(r => r.orca.id === nav.previousId && r.kind !== 'closed');
      const multiple = alerts && items.length > 1;
      const maxRows = at.h >= 4 ? 6 : at.h >= 3 ? 4 : 3;
      const slots = multiple && at.w > 2 && size.width >= 166 && size.height >= 96
        ? Math.min(items.length, maxRows, Math.floor((size.height - (size.height >= 152 ? 44 : 32)) / (size.height >= 200 ? (at.w >= 6 ? 54 : 42) : 32)))
        : 0;
      const split = !alerts && compact && size.width >= 410 && items.length > 1;
      const smallSlots = size.width < 165 ? 1 : Math.min(3, Math.max(1, Math.floor(size.height / 34))) * (split ? 2 : 1);
      const rowHeight = slots && (size.height - (size.height >= 152 ? 44 : 32)) / slots;
      const density = rowHeight >= 86 ? ' roomy' : rowHeight < 54 ? ' dense' : '';
      const shown = !compact || multiple ? items : items.slice(0, smallSlots);
      const empty = locked || !online ? reason : alerts ? !D.work && !valid ? 'noData'
        : D.work?.github?.error || (ready && !valid) ? 'noSource' : 'quiet' : reason || (query ? 'noMatch' : 'empty');
      const canRefresh = !PREVIEW && ready && hasCommand('orca-sessions-refresh') && online && !locked;
      const next = JSON.stringify([history, query, !!pending, canRefresh, empty, items.length,
        slots, split, density, other, hasPage, nav.currentId, previous && [previous.key, previous.title, previous.sub],
        shown.map(i => [i.key, i.title, i.sub, i.kind, age(i)])]);
      if (next === signature) return;
      signature = next;
      if (alerts) {
        queue = items;
        paintQueue();
      } else {
        tabs.forEach((tab, i) => {
          const active = history === !!i;
          const title = label(i ? 'history' : 'active');
          const count = active ? items.length : other;
          tab.replaceChildren(title, visible && h('b', null, count));
          tab.setAttribute('aria-label', visible ? title + ' ' + count : title);
          tab.setAttribute('aria-pressed', String(active));
        });
        search.disabled = !visible;
        expand.hidden = !hasPage;
        expand.disabled = PREVIEW;
        if (compact && hasPage) {
          expand.replaceChildren('Orca', visible && h('b',null,rows.length), icon('chevron-right'));
          expand.setAttribute('aria-label', label('page') + (visible ? ' ' + rows.length : ''));
        }
        reopen.hidden = !previous;
        reopen.disabled = !!pending || PREVIEW;
        reopen.title = previous ? [label('reopen'), previous.sub, previous.title].filter(Boolean).join(' · ') : label('reopen');
        reopen.setAttribute('aria-label',reopen.title);
        list.classList.toggle('several', shown.length > 1);
        list.classList.toggle('split', split);
      }
      refresh.disabled = !!pending || !canRefresh;
      list.setAttribute('aria-busy', String(!!pending));
      const scroll = list.scrollTop;
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      const focusKey = focused?.closest('.work-entry, .queue-row')?.dataset.key;
      list.classList.toggle('many', multiple);
      const nodes = !alerts ? shown.map(item => sessionCard(item,nav.currentId)) : multiple ? [preview(items, slots, density)] : shown.map(item => {
        const busy = isOpening(item);
        const status = label(busy ? 'opening' : item.kind);
        const action = item.orca ? label('open') : item.pr && bridge?.openGitHubPullRequest ? label('pr') : label('details');
        const key = button([status, item.title, item.sub, item.kind !== 'closed' && action].filter(Boolean).join(' · '),
          [h('span', 'work-status', status), h('strong', null, item.title),
           h('span', 'work-meta', item.sub)], () => activate(item));
        key.querySelector('.work-status').prepend(stateIcon(item));
        if (!busy) key.append(icon('chevron-right', 'notice-open'));
        key.disabled = !!pending || item.kind === 'closed' || (!!item.orca && PREVIEW);
        const line = h('div', 'work-entry ' + item.kind, key);
        line.dataset.key = item.key;
        if (!pending) line.append(button(label('dismiss'), icon('x'), () => {
          dismiss(item);
          list.querySelector('button')?.focus();
        }));
        return line;
      });
      if (!nodes.length) {
        const last = empty==='expired' && data?.updatedAt ? ' · '+new Date(data.updatedAt).toLocaleTimeString() : '';
        const message = h('div', 'work-message', label(empty)+last);
        if (alerts) {
          // Only a confirmed quiet state gets the check mark. Never imply an offline source is clear.
          const glyph = { locked: 'lock', noSource: 'warn', noData: 'hourglass', offline: 'signal' }[empty];
          if (empty === 'quiet') {
            message.prepend(h('span', 'notice-stack', h('span', 'notice-sheet', icon('bell')), icon('check')));
          } else if (glyph) message.prepend(icon(glyph));
        }
        message.setAttribute('role', 'status');
        if (!alerts && other > 0 && !compact) {
          const jump = label('jump',{n:other,tab:label(history ? 'active' : 'history')});
          const target = tabs[history ? 0 : 1];
          message.append(button(jump, jump, () => { target.click(); target.focus(); }));
        } else if (!alerts && canRefresh && !pending && compact && reason) message.append(button(label('retry'), label('retry'), () => request('orca-sessions-refresh')));
        nodes.push(message);
      }
      list.replaceChildren(...nodes);
      if (alerts) attention?.(shown.length>0);
      list.scrollTop = scroll;
      if (focused) {
        const row = [...list.querySelectorAll('[data-key]')].find(el => el.dataset.key === focusKey);
        (row?.firstElementChild || list.querySelector('button:enabled'))?.focus({preventScroll:true});
      }
    }
    draw();
    return { update: sync, destroy() { gone = true; window.removeEventListener('phonebox-work-seen',onSeen); resize?.disconnect(); closeQueue(); clearTimeout(timer); details?.close(); } };
  }
}
