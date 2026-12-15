'use strict';

// Loaded only by settings.html. Edits share the page's draft, Save and Revert.
function shortcutGridEditor(w, set) {
  const tr = (key, vars) => t('gridEdit.' + key, vars);
  const newId = () => 'grid-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const name = s => s.label || s.name || s.id || t('s.k.newShortcut');
  const face = s => {
    const el = h('span', { class: 'sg-face', 'aria-hidden': 'true' });
    paintDeckIcon(el, s);
    return el;
  };
  const root = h('div', { class: 'field sg-editor' });
  const add = h('button', { type: 'button', class: 'btn primary sm grid-new', onclick: openPicker }, icon('plus'), tr('new'));
  const status = h('span', { role: 'status', class: 'hint' });
  const ids = Array.isArray(w.options?.ids) ? w.options.ids : [];
  let auto = !ids.length && !w.options?.emptyGrid;
  // Match the panel's automatic grid. Only the session card can supply a session or review id.
  const available = () => cfg.shortcuts.filter(s => !/^orca-session-(?:select|review|open-completed)$/.test(s.id));
  let items = auto ? available() : ids.map(id => cfg.shortcuts.find(s => s.id === id)).filter(Boolean);
  let dragging = null;

  function commit(next, all, message, focusIndex, action) {
    if (auto && !all) set('keepPins', true);
    auto = all;
    items = next;
    const selected = auto ? [] : items.map(s => s.id || (s.id = newId()));
    set('emptyGrid', !auto && !selected.length);
    set('ids', selected);
    draw();
    status.textContent = message || '';
    const row = root.querySelectorAll('.sg-row')[focusIndex];
    (row?.querySelector('[data-act="' + action + '"]:enabled') || row?.querySelector('button:enabled') || add).focus();
  }

  function move(from, to, action) {
    if (from === null || from === to || to < 0 || to >= items.length) return;
    const next = items.slice(), [key] = next.splice(from, 1);
    next.splice(to, 0, key);
    commit(next, false, tr('moved', { name: name(key), n: to + 1 }), to, action);
  }

  function draw() {
    dragging = null;
    const list = h('ol', { class: 'sg-list' });
    items.forEach((key, i) => {
      function control(action, glyph, onclick, disabled = false) {
        const title = tr(action) + ' · ' + name(key);
        return h('button', { type: 'button', 'data-act': action, title, 'aria-label': title, disabled, onclick }, icon(glyph));
      }
      const row = h('li', { class: 'sg-row', draggable: 'true' },
        h('span', { class: 'sg-index' }, String(i + 1)), face(key), h('span', { class: 'sg-name', title: name(key) }, name(key)),
        control('up', 'chevron-up', () => move(i, i-1, 'up'), i === 0),
        control('down', 'chevron-down', () => move(i, i+1, 'down'), i === items.length-1),
        control('remove', 'x', () => commit(items.filter((_, j) => j !== i), false,
          tr('removed', { name: name(key) }), Math.min(i, items.length-2), 'remove')));
      row.ondragstart = e => {
        dragging = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/phonebox-grid-row', String(i));
      };
      row.ondragover = e => {
        if (dragging === null || dragging === i) return;
        e.preventDefault();
        row.dataset.drop = dragging < i ? 'after' : 'before';
      };
      row.ondragleave = e => { if (!row.contains(e.relatedTarget)) delete row.dataset.drop; };
      row.ondragend = () => { dragging = null; list.querySelectorAll('[data-drop]').forEach(r => delete r.dataset.drop); };
      row.ondrop = e => { e.preventDefault(); move(dragging, i); };
      list.append(row);
    });
    root.replaceChildren(
      h('div', { class: 'sg-head' }, h('strong', {}, tr('count', { n: items.length })), add),
      h('div', { class: 'sg-head' }, h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: auto, onchange: e => {
          const all = e.target.checked;
          commit(all ? available() : items, all);
          root.querySelector('input').focus();
        } }), tr('all')),
        items.length ? h('button', { type: 'button', class: 'sg-reset', onclick: () => commit([], false) }, tr('reset')) : null),
      items.length ? list : null, h('span', { class: 'hint' }, tr(!items.length ? 'manual' : auto ? 'allHint' : 'hint')), status);
  }

  function openPicker() {
    const body = h('div', { class: 'sg-body' }), tabs = h('div', { class: 'sg-tabs' });
    const dialog = h('dialog', { class: 'sg-picker', 'aria-label': tr('new') },
      h('div', { class: 'sg-head' }, h('strong', {}, tr('new')),
        h('button', { class: 'btn sm', type: 'button', onclick: () => dialog.close() }, tr('cancel'))),
      tabs, body, h('div', { class: 'hint' }, tr('library')));
    dialog.onclose = () => dialog.remove();
    dialog.onkeydown = e => {
      if ((e.ctrlKey || e.metaKey) && ['s','k'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.body.append(dialog);
    const modes = ['pick', 'web'];
    if (osName === 'macos') modes.push('app');
    for (const mode of modes) tabs.append(h('button', { type: 'button', 'data-mode': mode, onclick: () => show(mode) }, tr(mode)));
    dialog.showModal();
    show('pick');

    function include(key) {
      if (!root.isConnected || !dialog.open) { dialog.close(); return; }
      if (!cfg.shortcuts.includes(key)) {
        key.id = newId();
        cfg.shortcuts.push(key);
        renderDeck();
      }
      dialog.close();
      commit([...items, key], auto, tr('included', { name: name(key), n: items.length + 1 }), items.length, 'up');
    }

    function show(mode) {
      for (const button of tabs.children) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
      const message = h('div', { role: 'status', class: 'sg-message' });
      body.replaceChildren(message);
      let busy = false;
      async function create(input, button) {
        if (busy) return;
        busy = button.disabled = true;
        message.textContent = '';
        try {
          const res = await fetch('/api/settings/shortcut-draft', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
          if (!res.ok) {
            message.textContent = tr(res.status === 400 && mode === 'web' ? 'badSite' : 'failed');
            return;
          }
          const draft = await res.json();
          if (!dialog.open || !message.isConnected) return;
          const key = cfg.shortcuts.find(s => s.cmd === draft.cmd && !s.args && !s.toggle && !s.longPress && !s.value && !s.cwd) || draft;
          if (items.includes(key)) message.textContent = tr(mode === 'web' ? 'duplicate' : 'added');
          else include(key);
        } catch { message.textContent = tr('failed'); }
        finally { busy = button.disabled = false; }
      }
      if (mode === 'web') {
        const url = h('input', { type: 'text', inputmode: 'url', required: true, maxlength: 1500, placeholder: 'https://example.com' });
        const label = h('input', { type: 'text', maxlength: 60, placeholder: tr('optional') });
        const button = h('button', { type: 'submit', class: 'btn primary' }, tr('add'));
        body.prepend(h('form', { onsubmit: e => {
          e.preventDefault();
          const text = url.value.trim();
          create({ url: /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text, label: label.value.trim() }, button);
        } }, h('label', {}, tr('address'), url), h('label', {}, tr('name'), label), h('span', { class: 'hint' }, tr('favicon')), button));
        url.focus();
        return;
      }
      const search = h('input', { type: 'search', placeholder: tr('search'), 'aria-label': tr('search') });
      const results = h('div', { class: 'sg-results' });
      body.prepend(search, results);
      search.focus();
      function populate(entries) {
        function filter() {
          const q = search.value.toLocaleLowerCase().trim();
          const matches = entries.filter(s => name(s).toLocaleLowerCase().includes(q));
          message.textContent = matches.length ? '' : tr(q ? 'noMatch' : 'none');
          results.replaceChildren(...matches.map(s => {
            const app = mode === 'app', used = !app && items.includes(s);
            return h('button', { type: 'button', disabled: used,
              onclick: e => app ? create({ app: s.id }, e.currentTarget) : include(s) },
              app ? h('img', { class: 'sg-face', alt: '', loading: 'lazy', src: '/api/apps/icon?id=' + encodeURIComponent(s.id) }) : face(s),
              h('span', { class: 'sg-name' }, name(s)), used ? tr('added') : icon('plus'));
          }));
        }
        search.oninput = filter;
        filter();
      }
      if (mode === 'pick') populate(available());
      else {
        message.textContent = tr('loading');
        fetch('/api/apps').then(r => { if (!r.ok) throw Error(); return r.json(); })
          .then(data => populate(data.apps))
          .catch(() => message.replaceChildren(h('button', { type: 'button', class: 'btn', onclick: () => show(mode) }, tr('retry'))));
      }
    }
  }
  draw();
  return root;
}
