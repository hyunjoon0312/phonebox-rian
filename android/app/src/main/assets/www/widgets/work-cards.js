import { W } from '../registry.js';
import { desktop, pcKey } from './desk.js';
import { deckState } from './controls.js';
import { store, D, PREVIEW, agentClock, api, bridge, cfg, gotoPageRef, h, haptic, icon, online, pages, t, toast } from '../main.js';

const label = (key, vars) => t('s.work.' + key, vars);
const hasCommand = id => cfg.shortcuts?.some(s => s.id === id);
const validId = id => Number.isInteger(id) && id > 0 && id <= 4294967295;
const snapshot = () => D.push?.['orca-sessions']?.data;
const receipt = () => D.push?.['orca-session-result']?.data;
const current = data => data?.ok === true && !data.disabled && Array.isArray(data.sessions) &&
  Number.isFinite(data.updatedAt) && Math.abs(agentClock() - data.updatedAt) < 25000;
const rank = { input: 0, failed: 1, ci: 1, done: 2, running: 3, recent: 4, closed: 5 };
const byPriority = (a, b) => rank[a.kind] - rank[b.kind] || b.when - a.when;

function orcaRows(data) {
  return data.sessions.filter(s => validId(s?.id)).map(s => {
    const kind = s.canOpen === false ? 'closed' : ['waiting', 'blocked'].includes(s.state) ? 'input'
      : s.reviewPending ? 'done' : s.state === 'working' ? 'running' : 'recent';
    return { kind, key: ['orca', s.id, kind, s.reviewId || s.updatedAt].join('/'), orca: s,
      title: s.title || s.project || s.agent || 'Orca', sub: [s.project, s.agent].filter(Boolean).join(' · '),
      history: kind === 'recent' && !s.recentlyUsed, when: s.completedAt || s.lastActivityAt || s.updatedAt || 0 };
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
    if (alerts) root.classList.add('work-notice');
    const list = h('div', 'work-rows');
    const details = alerts ? sessionDetails() : null;
    // Keep acknowledgements on this panel. Store identifiers as digests, not session titles or repo names.
    const digest = text => Array.from(text).reduce((n,c)=>Math.imul(n^c.charCodeAt(0),16777619),2166136261).toString(36);
    const scope = () => 'desk-seen:'+pcKey();
    let savedFor, dismissed, tasks = [], loading = false, nextCheck = 0;
    function readSeen() {
      if (savedFor===scope()) return;
      savedFor=scope();
      dismissed=new Set(PREVIEW ? [] : store.get(savedFor,[]));
    }
    function dismiss(item) {
      readSeen();
      dismissed.add(digest(item.key));
      if (dismissed.size>100) dismissed.delete(dismissed.values().next().value);
      if (!PREVIEW) store.set(savedFor,[...dismissed]);
      draw();
    }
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
    search.oninput = () => { query = search.value.trim().toLowerCase(); draw(); };
    const tabs = ['active', 'history'].map((key, i) => button(label(key), label(key), () => {
      history = !!i;
      draw();
    }));
    const refresh = button(label('refresh'), icon('rotate-ccw'), () => request('orca-sessions-refresh'));
    if (!compact) root.append(h('div', 'work-tools', tabs, search, refresh));
    root.append(list);
    box.append(root);

    function finish(message) {
      if (gone || !pending) return;
      clearTimeout(timer);
      pending = null;
      if (message) toast(message, 'err');
      draw();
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
          sub: [s.tool, details.folderOf(s)].filter(Boolean).join(' · '), session: s, when: s.since || 0 });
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

    function draw() {
      const data = snapshot(), locked = D.state?.macSession?.locked;
      const ready = hasCommand('orca-session-select') && !data?.disabled;
      const valid = ready && current(data);
      const reason = locked ? 'locked' : !online ? 'offline' : !ready ? 'setup' : !valid ? 'expired' : '';
      if (locked || !online) details?.close();
      else details?.sync(D.work?.sessions || []);
      // State ticks also carry lock/connectivity changes. Avoid repeatedly sorting or rebuilding
      // an unchanged Orca snapshot when other computer statistics update.
      const visible = valid && !locked && online ? data : null;
      if (visible !== lastData) {
        lastData = visible;
        cachedRows = visible ? orcaRows(visible) : [];
      }
      const rows = cachedRows;
      const items = locked || !online ? [] : alerts ? nextAlerts(rows) : rows.filter(r => r.history === history &&
        (!query || (r.title + ' ' + r.sub).toLowerCase().includes(query))).sort(byPriority);
      const shown = compact ? items.slice(0, 1) : items;
      const empty = locked || !online ? reason : alerts ? !D.work && !valid ? 'noData'
        : D.work?.github?.error || (ready && !valid) ? 'noSource' : 'quiet' : reason || (query ? 'noMatch' : 'empty');
      const canRefresh = !PREVIEW && ready && hasCommand('orca-sessions-refresh') && online && !locked;
      const next = JSON.stringify([history, query, !!pending, canRefresh, empty, items.length,
        shown.map(i => [i.key, i.title, i.sub, i.kind])]);
      if (next === signature) return;
      signature = next;
      tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(history === !!i)));
      refresh.disabled = !!pending || !canRefresh;
      list.setAttribute('aria-busy', String(!!pending));
      const scroll = list.scrollTop;
      const focused = document.activeElement?.closest('.work-entry')?.dataset.key;
      const nodes = shown.map(item => {
        const busy = pending && item.orca && pending.value === (pending.id === 'orca-session-open-completed' ? item.orca.reviewId : item.orca.id);
        const status = label(busy ? 'opening' : item.kind);
        const more = compact && items.length > 1 ? label('more', { n: items.length - 1 }) : '';
        const action = item.orca ? label('open') : item.pr && bridge?.openGitHubPullRequest ? label('pr') : label('details');
        const key = button([status, item.title, item.sub, more, item.kind !== 'closed' && action].filter(Boolean).join(' · '),
          [h('span', 'work-status', status, more && h('small', null, more)), h('strong', null, item.title),
           h('span', 'work-meta', item.sub)], () => activate(item));
        if (alerts) {
          const glyph = busy ? 'hourglass' : item.kind === 'input' ? 'message-square' : item.kind === 'done' ? 'circle-check' : 'warn';
          key.querySelector('.work-status').prepend(icon(glyph));
          if (!busy) key.append(icon('chevron-right', 'notice-open'));
        }
        key.disabled = !!pending || item.kind === 'closed' || (!!item.orca && PREVIEW);
        const line = h('div', 'work-entry ' + item.kind, key);
        line.dataset.key = item.key;
        if (alerts && !pending) line.append(button(label('dismiss'), icon('x'), () => {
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
        if (!alerts && canRefresh && !pending && compact) message.append(button(label('retry'), label('retry'), () => request('orca-sessions-refresh')));
        nodes.push(message);
      }
      list.replaceChildren(...nodes);
      if (alerts) attention?.(shown.length>0);
      list.scrollTop = scroll;
      if (focused) [...list.children].find(el => el.dataset.key === focused)?.firstChild.focus({ preventScroll: true });
    }
    draw();
    return { update: sync, destroy() { gone = true; clearTimeout(timer); details?.close(); } };
  }
}
