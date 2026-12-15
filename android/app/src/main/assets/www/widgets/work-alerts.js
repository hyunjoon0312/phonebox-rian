// A read marks a particular request or completion, never the whole session.
// Retain the original panel digest so an existing dismissal can follow a device upgrade.
import { D, PREVIEW, api, emit, online, store } from '../main.js';
import { pcKey } from './desk.js';

export const sessionAlertKey = (s, kind) => [s.tool, s.id, kind, s.since].join('/');
const digest = key => Array.from(key).reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619), 2166136261).toString(36);
const marker = s => typeof s === 'string' && /^-?[0-9a-z]{1,7}$/.test(s);
const shared = s => /^[0-9a-f]{32}$/.test(s?.scope) && Number.isSafeInteger(s.version) && s.version >= 0 && Array.isArray(s.read);
const capacity = 256;
let active;

function accept(state, snapshot) {
  if (!shared(snapshot) || snapshot.scope !== state.scope || snapshot.version <= state.version) return;
  state.version = snapshot.version;
  state.read = new Set(snapshot.read.filter(marker));
}

function persist(state) {
  if (PREVIEW) return;
  if (state.scope) store.set(state.outbox, [...state.pending].slice(-capacity));
  else store.set(state.local, [...state.read].slice(-100));
}

// Serialize deltas. Ignore replies from a previous computer or an older stream frame.
// Retain unconfirmed changes across short disconnects, backgrounding and app restarts.
async function flush(state) {
  if (state !== active || !state.scope || state.busy || !state.pending.size || state.retry || PREVIEW) return;
  if (!online || D.state?.macSession?.locked || D.work?.alerts?.scope !== state.scope) return;
  const sent = [...state.pending].slice(0, capacity);
  const query = new URLSearchParams({scope: state.scope});
  for (const [op, flag] of [['read', true], ['unread', false]]) {
    const keys = sent.filter(([, value]) => value === flag).map(([key]) => key);
    if (keys.length) query.set(op, keys.join(','));
  }
  state.busy = true;
  try {
    const reply = await api('/work/alerts?' + query, 'POST');
    if (state !== active) return;
    if (!shared(reply) || reply.scope !== state.scope) throw Error('Stale inbox');
    accept(state, reply);
    for (const [key, value] of sent) if (state.pending.get(key) === value) state.pending.delete(key);
    state.backoff = 1000;
    persist(state);
  } catch {
    if (state !== active) return;
    state.retry = setTimeout(() => { state.retry = 0; flush(state); }, state.backoff);
    state.backoff = Math.min(state.backoff * 2, 30000);
  } finally {
    state.busy = false;
    if (active === state) {
      emit('work');
      if (!state.retry && state.pending.size) flush(state);
    }
  }
}

export function alertInbox() {
  const remote = !PREVIEW && shared(D.work?.alerts) ? D.work.alerts : null;
  const scope = remote?.scope;
  // The first work frame may precede the hostname. Recheck old local storage
  // once the computer is known. Do not cross the native bridge every tick.
  const host = D.state?.host;
  const local = scope && active?.scope === scope && active.host === host ? active.local : 'desk-seen:' + pcKey();
  if (!active || active.scope !== scope || active.local !== local && !scope) {
    if (active) clearTimeout(active.retry);
    const legacy = PREVIEW ? [] : store.get(local, []);
    const read = new Set(Array.isArray(legacy) ? legacy.filter(marker) : []);
    const outbox = 'desk-outbox:' + scope;
    const saved = scope ? store.get(outbox, []) : [];
    const pending = new Map(Array.isArray(saved) ? saved.filter(p =>
      Array.isArray(p) && marker(p[0]) && typeof p[1] === 'boolean').slice(-capacity) : []);
    active = { scope, version: -1, local, host, read, legacy: scope ? read : new Set(),
      pending, outbox, busy: false, backoff: 1000 };
  }
  if (remote) {
    if (active.local !== local) {
      const legacy = store.get(local, []);
      active.legacy = new Set(Array.isArray(legacy) ? legacy.filter(marker) : []);
      active.local = local;
    }
    active.host = host;
    accept(active, remote);
    flush(active);
  }
  return active;
}

export function alertRead(key, state = alertInbox()) {
  const id = digest(key);
  // Only migrate a digest that matches a real, current alert on this computer.
  if (state.legacy.delete(id)) {
    if (!state.read.has(id) && !state.pending.has(id)) {
      state.pending.set(id, true);
      persist(state);
      queueMicrotask(() => flush(state));
    }
    store.set(state.local, [...state.legacy]);
  }
  return state.pending.get(id) ?? state.read.has(id);
}

export function markAlerts(keys, read = true) {
  if (PREVIEW || !keys.length) return;
  const state = alertInbox();
  for (const key of keys) {
    const id = digest(key);
    if (state.scope) state.pending.set(id, read);
    else if (read) state.read.add(id);
    else state.read.delete(id);
  }
  persist(state);
  emit('work');
  flush(state);
}

export function waitingCount() {
  const inbox = alertInbox();
  return (D.work?.sessions || []).filter(s => s.id && s.status === 'waiting' && s.recent !== false &&
    !alertRead(sessionAlertKey(s, 'input'), inbox)).length;
}
