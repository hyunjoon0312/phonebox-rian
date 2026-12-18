import { W } from '../registry.js';
import { desktop } from './desk.js';
import { alertInbox, alertRead, markAlerts, sessionAlertKey } from './work-alerts.js';
import { deckState } from './controls.js';
import { D, PREVIEW, agentClock, ago, api, bridge, cfg, gotoPageRef, h, haptic, icon, online, pages, t, toast } from '../main.js';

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

// Group within each priority, keeping the most recently active project first.
// A waiting session must never disappear behind another project's running work.
function homeSessions(items) {
  const groups = new Map();
  for (const row of items.sort(byPriority)) {
    const key = JSON.stringify([row.kind, row.orca.project || row.orca.id]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return Array.from(groups.values()).flat();
}

function orcaRows(data) {
  return data.sessions.filter(s => validId(s?.id)).map(s => {
    const history = !s.reviewPending && !['working','waiting','blocked'].includes(s.state) && !s.recentlyUsed;
    const workspace = s.workspace && s.workspace !== 'master' && s.workspace !== s.project ? s.workspace : '';
    const kind = s.canOpen === false ? 'closed' : ['waiting', 'blocked'].includes(s.state) ? 'input'
      : s.reviewPending ? 'done' : s.state === 'working' ? 'running' : history ? 'past' : 'recent';
    return { kind, workspace, key: ['orca', s.id, kind, s.reviewId || s.updatedAt].join('/'), orca: s,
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
  W['orca-sessions'] = { needs: ['push', 'state', 'work', 'tick'], create: (box, ctx) => create(box, ctx, false) };
  W['work-alert'] = { needs: ['push', 'state', 'work', 'tick'], create: (box, ctx) => create(box, ctx, true) };

  function create(box, ctx, alerts) {
    const { w, at = w, attention } = ctx;
    const hub = !alerts && w.options?.homeAlerts === true;
    const hasAlerts = alerts || hub;
    const compact = hub || alerts || at.w < 4 || at.h < 3;
    const root = h('div', 'work-cards' + (hub ? ' orca-hub' : compact ? ' compact' : ''));
    root.classList.add(alerts ? 'work-notice' : 'orca-widget');
    const list = h('div', 'work-rows');
    const details = hasAlerts ? sessionDetails() : null;
    let inbox, tasks = [], loading = false, nextCheck = 0;
    function dismiss(...items) {
      markAlerts(items.map(item => item.key));
    }
    async function checkTasks() {
      if (!hasAlerts || loading || PREVIEW || !online || D.state?.macSession?.locked || Date.now()<nextCheck) return;
      if (!pages.some(p=>p.widgets?.some(w=>w.type==='task-runner'))) return;
      loading=true;
      try { tasks=(await deckState()).actions?.filter(a=>a.kind==='task' && /^(Failed|Timed out)/.test(a.state))||[]; }
      catch { tasks=[]; }
      finally { loading=false; nextCheck=Date.now()+5000; }
      if (!gone) draw();
    }
    let history = false, query = '', pending = null, timer, signature, gone = false;
    let lastData, cachedRows = [], homeRows = [], summary = [];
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
    const bell = hub ? button(label('showAll'), icon('bell'), openQueue) : null;
    if (hub) {
      bell.className = 'orca-bell';
      bell.setAttribute('aria-haspopup', 'dialog');
      root.append(h('div', 'orca-hub-head', expand, bell));
    } else if (!compact) root.append(h('div', 'work-tools', tabs, search, reopen, refresh, expand));
    else if (!alerts) root.append(expand);
    root.append(list);
    box.append(root);

    // Render according to the actual space, including portrait reflow and stacked widgets.
    let queue = [], queueSignature, sheet = null, filter = 'all', undo = [], size = { width: 0, height: 0 };
    const cardGrid = hub || !compact;
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(([entry]) => {
      if (gone) return;
      size = entry.contentRect;
      if (cardGrid) fitCards();
      else draw();
    }) : null;
    resize?.observe(list);

    // Measure the space left *after* the heading and safe insets. A preview can
    // be scaled with a transform, so use layout pixels, not a screen rectangle.
    function fitCards() {
      const { width, height } = size;
      if (!width || !height) return;
      const count = list.firstElementChild?.classList.contains('work-entry') ? list.childElementCount : 0;
      list.classList.toggle('fitted', count > 0);
      if (!count) {
        list.style.removeProperty('--orca-columns');
        list.style.removeProperty('--orca-height');
        return;
      }
      const style = getComputedStyle(list);
      const gap = parseFloat(style.rowGap) || 0;
      const scale = Math.max(1, parseFloat(style.getPropertyValue('--widget-font-scale')) || 1);
      const wide = width >= 500 && height >= 220;
      const fit = (available, target) => Math.max(1, Math.floor((available + gap) / (target + gap)));

      // Prefer full titles. If another row would be cut off, try a narrower
      // column before falling back to two-line tiles and whole-row scrolling.
      const rows = fit(height, 76 * scale);
      const maxRows = fit(height, Math.max(44, 34 * scale + 6));
      const capacity = fit(width, Math.max(wide ? 188 : 104, 56 * scale));
      const maxColumns = wide ? capacity : Math.min(count, capacity);
      const preferred = fit(width, (wide ? (count > 6 ? 200 : 244) : 166) * scale);
      const needed = Math.ceil(count / rows);
      const required = needed <= maxColumns ? needed : Math.ceil(count / maxRows);
      // Use the full width on narrow phones at large text sizes. Stack
      // three whole cards in portrait when there is room, otherwise snap
      // to two rows. Keep equal cells so a fourth session fills the free slot.
      const largeRows = hub && count === 3 && scale >= 1.6 && !wide ? fit(height, 26 * scale + 3) : 0;
      const stacked = largeRows >= 2 && width < 178 * scale;
      const columns = stacked ? 1 : largeRows >= 2 ? 2 : Math.min(maxColumns, Math.max(preferred, required));
      const visible = Math.min(largeRows >= 2 ? largeRows : maxRows, Math.ceil(count / columns));
      const limit = wide ? Math.min(112, Math.max(96, (height - 2 * gap) / 3)) : 164;
      const cardHeight = Math.min(limit * scale, (height - (visible - 1) * gap) / visible);
      list.style.setProperty('--orca-columns', columns);
      list.style.setProperty('--orca-height', cardHeight + 'px');
    }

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
    // Keep the actual press targets alive across "just now" -> "1m ago".
    // Only visible timestamps subscribe to the existing tick, no extra timers.
    const cardTimes = [];
    function watchAge(item, time, key, name, expanded = false) {
      if (!time) return;
      const updates = expanded ? sheet.times : cardTimes;
      updates.push(() => {
        const next = age(item);
        if (next === time.data) return;
        time.data = next;
        key.title = name();
        key.setAttribute('aria-label', key.title);
      });
    }
    function queueRow(item, expanded, tile = false) {
      const status = label(isOpening(item) ? 'opening' : item.kind);
      const source = item.sub || (item.orca ? 'Orca' : '');
      const elapsed = age(item);
      const time = elapsed && document.createTextNode(elapsed);
      const name = () => [status, item.title, source, time?.data, item.orca ? label('open') : label('details')].filter(Boolean).join(' · ');
      const inline = !tile && time;
      const meta = (source || inline) && h('small', null, source, source && inline && ' · ', inline);
      const key = button(name(), [
        h('span', 'queue-state', stateIcon(item), h('span', null, status)),
        h('span', 'queue-copy', h('strong', null, item.title), meta),
        tile && time ? h('span', 'queue-age', time) : !expanded && icon('chevron-right', 'queue-go')
      ], () => choose(item));
      watchAge(item, time, key, name, expanded);
      key.disabled = !!pending || PREVIEW;
      const line = h('div', 'queue-row ' + group(item), key);
      line.dataset.key = item.key;
      if (expanded) {
        const remove = button(label('dismiss') + ' · ' + item.title, icon('x'), () => {
          if (!sheet || pending || !line.isConnected || !queue.includes(item)) return;
          // Keep the touched slot. A second tap must not dismiss its neighbour.
          undo = [];
          const index = [...sheet.rows.children].indexOf(line);
          sheet.removed.push({key:item.key, title:item.title, index, height:line.getBoundingClientRect().height});
          sheet.removed.sort((a,b) => a.index - b.index);
          dismiss(item);
        });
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
      const tile = density.includes('tiles');
      const rows = items.slice(0, slots).map(item => queueRow(item, false, tile));
      return h('div', 'queue-preview' + density, open, rows);
    }

    function closeQueue() {
      if (!sheet) return;
      const { backdrop, opener } = sheet;
      window.removeEventListener('resize', sheet.fit);
      // Rotation may have rebuilt the clock behind this dialog.
      const clock = sheet.clock?.isConnected ? sheet.clock : sheet.clock && box.closest('.page')?.querySelector('.status');
      sheet = null;
      undo = [];
      backdrop.remove();
      if (gone || !online || D.state?.macSession?.locked) return;
      // The clock loses its waiting button when the last prompt is read.
      const target = [opener, clock?.querySelector('.smini'), clock?.querySelector('.clock-summary'), bell, list.querySelector('button:enabled')]
        .find(b => b?.isConnected && !b.disabled && b.getClientRects().length);
      target?.focus({preventScroll:true});
    }

    function openQueue(event, opener = event?.currentTarget) {
      if (PREVIEW || sheet || !online || D.state?.macSession?.locked || (!hub && !queue.length)) return;
      filter = 'all';
      const close = button(label('close'), t('panel.close'), closeQueue);
      const heading = h('h2');
      const tabs = ['all','input','failed','done'].map(kind => {
        const tab = button(label(kind), '', () => {
          if (kind !== filter) sheet.removed = [];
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
        sheet.removed = [];
        if (undo.length) {
          const keys = undo;
          undo = [];
          markAlerts(keys, false);
        } else {
          const completed = queue.filter(item => item.kind === 'done');
          undo = completed.map(item => item.key);
          dismiss(...completed);
        }
        (clear.hidden ? close : clear).focus({preventScroll:true});
      });
      const footer = h('div', 'queue-foot', h('span', null, label(inbox?.scope ? 'shared' : 'local')), clear);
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
      // Freeze the frame between viewport changes. A portrait row stacks
      // the status above the title, so undo slots must resize with it.
      function fit() {
        dialog.style.height = '';
        if (sheet.removed.length) {
          const height = rows.querySelector('.queue-row')?.getBoundingClientRect().height || 0;
          for (const row of sheet.removed) row.height = height;
          for (const slot of rows.querySelectorAll('.queue-undo')) slot.style.minHeight = height + 'px';
        }
        dialog.style.height = dialog.getBoundingClientRect().height + 'px';
      }
      sheet = {backdrop, heading, tabs, rows, footer, clear, close, opener, fit, removed:[], times:[], clock:opener?.closest('.status')};
      document.body.append(backdrop);
      paintQueue();
      fit();
      window.addEventListener('resize', fit);
      close.focus({preventScroll:true});
    }

    function quietState() {
      return !D.work && !lastData ? 'noData'
        : D.work?.github?.error || (hasCommand('orca-session-select') && !lastData) ? 'noSource' : 'quiet';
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
      const old = focused?.closest('.queue-row, .queue-undo');
      const index = [...rows.children].indexOf(old);
      const top = rows.scrollTop;
      sheet.times.length = 0;
      const children = visible.map(item => queueRow(item, true));
      const removed = sheet.removed;
      const empty = !children.length;
      function feedback(quiet) {
        const message = h('p', quiet ? 'queue-empty' : 'queue-result',
          label(quiet ? (queue.length ? 'noMatchFilter' : quietState()) : 'dismissed'));
        message.setAttribute('role', 'status');
        return message;
      }
      if (empty && !removed.length) children.push(feedback(true));
      // Each removal owns one spot for the life of this view. A second
      // removal must not collapse the first spot or change its undo target.
      for (const row of removed) {
        const multiple = removed.length > 1;
        const action = multiple ? label('undo') + ' · ' + row.title : label('undo');
        const restore = button(action, [icon('rotate-ccw'), label('undo')], () => {
          if (pending || !restore.isConnected || !sheet?.removed.includes(row) || inbox !== alertInbox()) return;
          sheet.removed = sheet.removed.filter(r => r !== row);
          markAlerts([row.key], false);
        });
        if (!multiple) restore.setAttribute('aria-description', row.title);
        restore.disabled = !!pending;
        // When there are several undo buttons the position alone is ambiguous.
        const result = multiple ? h('div', 'queue-result queue-removed',
          h('span', null, label('dismissed')), h('bdi', 'queue-origin', row.title)) : feedback(empty);
        const slot = h('div', 'queue-undo', result, restore);
        slot.style.minHeight = row.height + 'px';
        slot.dataset.key = row.key;
        children.splice(row.index, 0, slot);
      }
      rows.setAttribute('aria-busy', String(!!pending));
      rows.replaceChildren(...children);
      rows.scrollTop = top;
      clear.hidden = !undo.length && (!counts.done || !['all','done'].includes(filter));
      footer.hidden = clear.hidden && (!inbox?.scope || !visible.length);
      clear.textContent = undo.length ? label('undo') : label('clear') + ' ' + counts.done;
      clear.setAttribute('aria-label', clear.textContent);
      clear.disabled = !!pending;
      if (index >= 0) {
        const target = children.find(el => el.dataset.key === old.dataset.key) || children[Math.min(index,children.length-1)];
        const next = target?.querySelector(old.lastElementChild === focused ? 'button:last-child' : 'button:first-child');
        (next && !next.disabled ? next : close).focus({preventScroll:true});
      } else if (focused === clear && clear.hidden) close.focus();
    }

    function finish(message) {
      if (gone || !pending) return;
      clearTimeout(timer);
      // The receipt belongs to the item actually tapped. A newer prompt in
      // this same terminal may already have replaced it in the live queue.
      const { alertKey, owner } = pending;
      pending = null;
      if (message) toast(message, 'err');
      else {
        closeQueue();
        if (alertKey && owner === alertInbox()) markAlerts([alertKey]);
      }
      draw();
    }

    // One request per tap. The adapter verifies the exact completion token before
    // focusing and acknowledging. A timeout never schedules a second focus.
    function request(id, value, item) {
      if (PREVIEW || pending || !online || D.state?.macSession?.locked || !hasCommand(id)) return;
      if (value != null && (!current(snapshot()) || !validId(value))) return;
      haptic();
      const alertKey = item && ['input', 'done'].includes(item.kind) ? item.key : null;
      const ticket = pending = { id, value, alertKey, owner: alertKey && alertInbox(),
        after: receipt()?.at || 0, stamp: snapshot()?.updatedAt };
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
        items.push({ kind, key: sessionAlertKey(s, kind), title: details.titleOf(s) || s.tool,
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
      const currentInbox = alertInbox();
      if (inbox && inbox !== currentInbox) closeQueue();
      inbox = currentInbox;
      // A new question in the same session is a different event. Retire
      // local undo when the original disappears or another panel restores it.
      if (sheet?.removed.length) {
        const current = new Set(items.map(item => item.key));
        sheet.removed = sheet.removed.filter(row => current.has(row.key) && alertRead(row.key, inbox));
      }
      return items.filter(item => !alertRead(item.key, inbox)).sort(byPriority);
    }

    function activate(item) {
      if (pending || !online || D.state?.macSession?.locked) return;
      if (item.orca) {
        const s = item.orca;
        if (s.canOpen === false) return;
        if (!current(snapshot())) { draw(); return; }
        return item.kind === 'done' && validId(s.reviewId) && hasCommand('orca-session-open-completed')
          ? request('orca-session-open-completed', s.reviewId, item) : request('orca-session-select', s.id, item);
      }
      if (item.task || (item.pr && D.state?.os==='macos')) {
        desktop(item.task?'log':'pr',item.task?.id||item.sub).then(ok=>{if(ok&&!gone) dismiss(item);});
        return;
      }
      if (item.session) {
        const live = D.work?.sessions?.find(s => s.id === item.session.id && s.tool === item.session.tool);
        if (live) {
          details.openDetails(live);
          dismiss(item);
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
      const time = elapsed && document.createTextNode(elapsed);
      const name = () => [selected && label('selected'), item.sub, status, item.title, time?.data, !closed && label('open')].filter(Boolean).join(' · ');
      const repo = item.orca.project || item.workspace || item.orca.agent || 'Orca';
      // Preserve the end of long sibling names such as service-android and service-ios.
      const chars = Array.from(repo);
      const tail = chars.length > 11 ? chars.splice(-4).join('') : '';
      const meta = h('span', 'work-meta', h('span', 'orca-repo', chars.join('')),
        tail && h('span', 'orca-suffix', tail));
      const context = [item.workspace, item.orca.agent].filter(s => s && s !== repo);
      const detail = context.length ? h('span', 'orca-context', context.join(' · ')) : null;
      const footer = h('span', 'orca-footer', meta, context.length ? h('span', 'orca-hint', context[0]) : null);
      const state = h('span', 'work-status', status);
      const title = h('strong', null, item.title);
      const extra = (selected || time) && h('span', 'orca-extra', selected && h('span', null, label('selected')), time);
      const content = [h('span', 'orca-line', state, detail, extra), title, footer];
      const key = button(name(), content, () => activate(item));
      watchAge(item, time, key, name);
      key.disabled = !!pending || closed || PREVIEW;
      key.setAttribute('aria-busy', String(!!busy));
      if (selected) key.setAttribute('aria-current','true');
      const line = h('div', 'work-entry ' + item.kind, key);
      line.dataset.key = String(item.orca.id);
      return line;
    }

    function drawHeader() {
      const descriptions = [label('page')];
      const badges = summary.map(([kind, count]) => {
        descriptions.push(label(kind) + ' ' + count);
        const text = summary.length === 1 ? kind : {input:'shortInput', running:'shortRunning', done:'shortDone'}[kind];
        const glyph = {input:'message-square', running:'play', done:'circle-check'}[kind];
        return h('span', 'orca-count ' + kind, icon(glyph), h('span', null, label(text)), h('b', null, count));
      });
      // Preserve the translated word order. On very narrow headings only
      // the brand remains visible, with the full name still on the button.
      const title = label('orcaTitle').split(/(Orca)/).map(part => part === 'Orca' ? part : h('span', null, part));
      const heading = [icon('monitor'), h('span', 'orca-title', title)];
      if (hub && !expand.disabled) heading.push(icon('chevron-right'));
      expand.replaceChildren(...heading, ...badges);
      if (!hub) expand.append(icon('chevron-right'));
      expand.setAttribute('aria-label', descriptions.join(' · '));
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
        if (hub) homeRows = homeSessions(cachedRows.filter(row => !row.history));
        if (!alerts && compact) {
          // Count all actionable sessions, even when only the top cards fit.
          const counts = {input: 0, running: 0, done: 0};
          for (const row of cachedRows) if (row.kind in counts) counts[row.kind]++;
          summary = Object.entries(counts).filter(([, count]) => count > 0);
        }
      }
      const rows = cachedRows;
      if (!alerts && locked && search.value) search.value = query = '';
      const matches = !alerts && query ? rows.filter(r => [r.title, r.sub, r.orca.workspace].join(' ').toLowerCase().includes(query)) : rows;
      // Opening the dialog and updates to the cards behind it must not replace the
      // button under a finger. Keep the item objects too: choose() checks identity.
      const incoming = hasAlerts && !locked && online ? nextAlerts(rows) : [];
      const view = hasAlerts && JSON.stringify([!!pending, quietState(), inbox?.scope,
        sheet?.removed.length ? sheet.removed.map(r => r.key) : null,
        incoming.map(i => [i.key, i.title, i.sub, i.kind, i.when])]);
      const queueChanged = hasAlerts && view !== queueSignature;
      const notices = queueChanged ? incoming : queue;
      const items = locked || !online ? [] : alerts ? notices : hub ? homeRows
        : matches.filter(r => r.history === history).sort(bySession);
      const other = matches.length - items.length;
      const nav = visible?.navigation || {};
      const hasPage = !alerts && !!page() && !locked && online;
      previous = !alerts && nav.previousId !== nav.currentId &&
        rows.find(r => r.orca.id === nav.previousId && r.kind !== 'closed');
      const multiple = alerts && items.length > 1;
      // A visible inbox can survive a change to the page grid.
      const { at = w } = ctx;
      const maxRows = at.h >= 4 ? 6 : at.h >= 3 ? 4 : 3;
      const slots = multiple && at.w > 2 && size.width >= 166 && size.height >= 96
        ? Math.min(items.length, maxRows, Math.floor((size.height - (size.height >= 152 ? 44 : 32)) / (size.height >= 200 ? (at.w >= 6 ? 54 : 42) : 32)))
        : 0;
      const split = !alerts && !hub && compact && size.width >= 410 && items.length > 1;
      const smallSlots = size.width < 165 ? 1 : Math.min(3, Math.max(1, Math.floor(size.height / 54))) * (split ? 2 : 1);
      const rowHeight = slots && (size.height - (size.height >= 152 ? 44 : 32)) / slots;
      const tiles = slots >= 2 && slots <= 4 && size.width >= slots * 174;
      const density = tiles ? ' tiles' : rowHeight >= 86 ? ' roomy' : rowHeight < 54 ? ' dense' : '';
      const shown = hub || !compact || multiple ? items : items.slice(0, smallSlots);
      const empty = locked || !online ? reason : alerts ? quietState() : reason || (query ? 'noMatch' : 'empty');
      const canRefresh = !PREVIEW && ready && hasCommand('orca-sessions-refresh') && online && !locked;
      const next = JSON.stringify([history, query, !!pending, canRefresh, empty, items.length,
        slots, split, density, other, hasPage, summary, view,
        nav.currentId, previous && [previous.key, previous.title, previous.sub],
        !alerts && shown.map(i => [i.key, i.title, i.sub, i.kind, i.when])]);
      if (sheet && !queueChanged) for (const tick of sheet.times) tick();
      if (next === signature) {
        for (const tick of cardTimes) tick();
        return;
      }
      cardTimes.length = 0;
      signature = next;
      if (hasAlerts) {
        queueSignature = view;
        queue = notices;
        if (hub) {
          const count = queue.length;
          bell.hidden = locked || !online;
          bell.disabled = PREVIEW || !!pending;
          bell.replaceChildren(icon('bell'));
          if (count) bell.append(h('b', null, count));
          bell.setAttribute('aria-label', label('showAll') + ' · ' + label('count', {n:count}));
          attention?.(count > 0);
        }
        if (queueChanged) paintQueue();
      }
      if (!alerts) {
        tabs.forEach((tab, i) => {
          const active = history === !!i;
          const title = label(i ? 'history' : 'active');
          const count = active ? items.length : other;
          tab.replaceChildren(title, ...(visible ? [h('b', null, count)] : []));
          tab.setAttribute('aria-label', visible ? title + ' ' + count : title);
          tab.setAttribute('aria-pressed', String(active));
        });
        search.disabled = !visible;
        // Keep the home title in place through reconnects. Session counts
        // and actions stay unavailable until the Mac is back and unlocked.
        expand.hidden = !hasPage && (!hub || locked);
        expand.disabled = PREVIEW || !hasPage;
        if (compact) drawHeader();
        reopen.hidden = !previous;
        reopen.disabled = !!pending || PREVIEW;
        reopen.title = previous ? [label('reopen'), previous.sub, previous.title].filter(Boolean).join(' · ') : label('reopen');
        reopen.setAttribute('aria-label',reopen.title);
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
      if (cardGrid) fitCards();
      if (alerts) attention?.(shown.length>0);
      list.scrollTop = scroll;
      if (focused) {
        const row = [...list.querySelectorAll('[data-key]')].find(el => el.dataset.key === focusKey);
        (row?.firstElementChild || list.querySelector('button:enabled'))?.focus({preventScroll:true});
      }
    }
    draw();
    return {
      update: sync,
      keepOpenOnResize: () => !!sheet && online && !D.state?.macSession?.locked && inbox === alertInbox(),
      openAlert(key, opener) {
        if (!hasAlerts || gone || pending || !online || D.state?.macSession?.locked) return false;
        if (document.querySelector('.session-backdrop') && !sheet) return false;
        const item = key && queue.find(row => row.key === key);
        if (!queue.length || (key && !item)) return false;
        if (item) choose(item);
        else openQueue(null, opener);
        return true;
      },
      destroy() { gone = true; resize?.disconnect(); closeQueue(); clearTimeout(timer); details?.close(); }
    };
  }
}
