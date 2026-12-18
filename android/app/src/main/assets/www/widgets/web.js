import { $, API, I18n, LOCALE, PANEL_HEADERS, agentClock, ago, api, curPage, pages, h, haptic, icon, safeFetch, sizeCanvas, store, t, tick, toast, tp } from '../main.js';
import { word } from './desk.js';
import { W } from '../registry.js';
import { TABLET_MIN_PX } from '../grid.js';
import { cached, cachedDaily, cachedText, dailyFresh, every, fmtNum, fresh, lines, pctSpan, sparkLine } from './helpers.js';

// ---------------------------------------------------------------- the internet
W.hackernews = {
  needs: ['tick'],
  create(box) {
    const list = h('div', 'hn-list', h('div', 'empty', t('w.loading')));
    box.style.setProperty('--c', '#ff6600');
    box.append(h('div', 'w-title', 'Hacker News', h('span', 'w-sub', '')), list);
    const load = every(15 * 60_000, async () => {
      try {
        const key = 'hn';
        let data = store.get('nc:' + key, null);
        if (!data || Date.now() - data.at > 15 * 60_000) {
          const ids = (await cached('hn-ids', 'https://hacker-news.firebaseio.com/v0/topstories.json', 15 * 60_000)).slice(0, 15);
          const ctl = new AbortController();
          let timer;
          let items;
          try {
            const deadline = new Promise((_, reject) => {
              timer = setTimeout(() => { ctl.abort(); reject(new Error('timeout')); }, 10_000);
            });
            const requests = ids.map((id) => safeFetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, { signal: ctl.signal })
              .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).catch(() => null));
            items = await Promise.race([Promise.all(requests), deadline]);
          } finally { clearTimeout(timer); }
          if (ids.length && !items.some(Boolean)) throw new Error('No stories available');
          data = { at: Date.now(), data: items.filter(Boolean).map((i) => ({ t: i.title, u: i.url, s: i.score, c: i.descendants || 0 })) };
          store.set('nc:' + key, data);
        }
        box.querySelector('.w-sub').textContent = ago(data.at);
        const n = Math.max(1, Math.floor((box.clientHeight - 30) / 33));
        list.replaceChildren(...data.data.slice(0, n).map((s, i) => {
          let host = '';
          try { host = s.u ? new URL(s.u).hostname.replace(/^www\./, '') : 'news.ycombinator.com'; } catch (_) {}
          return h('div', 'hn-i', h('span', 'hn-r', i + 1), h('div', 'hn-b', h('div', 'hn-t', s.t), h('div', 'hn-m', `▲ ${s.s} · ${s.c} comments · ${host}`)));
        }));
      } catch (_) { if (!list.querySelector('.hn-i')) list.replaceChildren(h('div', 'empty', t('w.offline'))); return false; }
    });
    return { update: load };
  },
};

// Headlines from the RSS / Atom feeds set up on the PC. The agent fetches them (at most every 15 minutes); the
// phone gets titles, the feed's name and times, and opens an article on the PC by its id. The list scrolls, and an
// article opened from this phone loses its accent bar (the ids it opened are kept on the phone).
const FEEDS_READ = 'feeds-read', FEEDS_READ_MAX = 500, FEEDS_SHOWN = 60;
const feedsRead = () => new Set(store.get(FEEDS_READ, []));
const markFeedRead = (id) => {
  const ids = store.get(FEEDS_READ, []).filter((x) => x !== id);
  ids.push(id);
  store.set(FEEDS_READ, ids.slice(-FEEDS_READ_MAX));
};
W.feeds = {
  needs: ['tick'],
  create(box, { o }) {
    const only = String(o.feed || '').trim().toLowerCase();
    const onlyCat = String(o.category || '').trim().toLowerCase();
    const showSource = o.showSource !== false, showTime = o.showTime !== false;
    const lineCount = ['2', '3'].includes(String(o.lines)) ? +o.lines : 1;
    const list = h('div', 'fd-list', h('div', 'empty', t('w.loading')));
    if (lineCount > 1) { list.classList.add('wrap'); list.style.setProperty('--fl', lineCount); }
    const sub = h('span', 'w-sub', '');
    box.style.setProperty('--c', '#f59e0b');
    if (o.title !== '') box.append(h('div', 'w-title', o.title || tp('News'), sub));
    box.append(list);
    let data = null, lastKey = '', busy = null;
    const open = async (it) => {
      if (!it.openable || busy) return;
      // this widget's own option, not just whether some widget allows it (the agent checks the latter)
      if (o.open !== true || !data?.canOpen) { toast(t('w.feeds.openOff'), 'err'); return; }
      haptic();
      busy = it.id;
      // one deadline for the request and its body, so a stalled answer can't leave the widget refusing taps
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch(`${API}/feeds/open?id=${encodeURIComponent(it.id)}`, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS, signal: ctl.signal });
        const j = await r.json().catch(() => ({}));
        if (r.ok) { toast(t('w.feeds.opening'), 'ok'); markFeedRead(it.id); lastKey = ''; render(); }
        else toast(j.error || t('w.feeds.openFailed'), 'err');
      } catch (_) { toast(t('panel.pcNoAnswer'), 'err'); }
      finally { clearTimeout(timer); busy = null; }
    };
    const render = () => {
      const items = (data?.items || []).filter((i) => {
        if (only && i.source.toLowerCase() !== only) return false;
        if (onlyCat && (i.category || '').toLowerCase() !== onlyCat) return false;
        return true;
      }).slice(0, FEEDS_SHOWN);
      const canOpen = o.open === true && !!data?.canOpen;
      const read = feedsRead();
      const key = JSON.stringify([!!data, canOpen, items.map((i) => i.id + (read.has(i.id) ? '.' : '')), data?.errors, Math.floor(Date.now() / 60_000)]);
      if (key === lastKey) return;
      lastKey = key;
      const err = (data?.errors || []).filter((e) => !only || e.toLowerCase().startsWith(only + ':'));
      sub.replaceChildren(...(err.length ? [icon('warn')] : []));
      sub.title = err.join('\n');
      if (!data) return;
      if (!items.length) {
        const filterName = o.category && o.feed ? `${o.category} · ${o.feed}` : (o.category || o.feed);
        list.replaceChildren(h('div', 'empty', err.length ? err[0] : data.updated && (data.items || []).length ? t('w.feeds.noneFrom', { name: filterName }) : t('w.feeds.addInSettings')));
        return;
      }
      // the list is rebuilt every minute (the ages): keep where it was scrolled to
      const top = list.scrollTop;
      list.replaceChildren(...items.map((it) => {
        const meta = [showSource ? it.source : '', showTime && it.published ? ago(it.published) : ''].filter(Boolean).join(' · ');
        const link = it.openable && canOpen;
        const row = h('div', 'fd-i' + (link ? ' link' + (read.has(it.id) ? ' read' : '') : ''), h('div', 'fd-t', it.title), meta ? h('div', 'fd-m', meta) : null);
        row.onclick = () => open(it);
        return row;
      }));
      list.scrollTop = top;
    };
    const load = every(60_000, async () => {
      try { data = await api('/feeds', 'GET', 5000); lastKey = ''; render(); }
      catch (_) { if (!data) list.replaceChildren(h('div', 'empty', t('w.offline'))); return false; }
    });
    return { update() { load(); render(); } };
  },
};

W.exchange = {
  needs: ['tick'],
  create(box, { o }) {
    const base = (o.base || 'EUR').trim().toUpperCase();
    const syms = [...new Set(lines(o.symbols, ['TRY', 'USD', 'GBP']).map((s) => s.toUpperCase()).filter((s) => /^[A-Z]{3}$/.test(s)))].slice(0, 8);
    const useCbr = o.cbr === true;
    const useBcra = o.bcra === true;
    const useBanrep = o.banrep === true;
    let alive = true;
    const list = h('div', 'fx-list', h('div', 'empty', t('w.loading')));
    const subtitle = h('span', 'w-sub', '');
    box.append(h('div', 'w-title', base==='KRW'?'KRW · '+word('daily'):`1 ${base}`, subtitle), list);

    const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dateRange = () => ({ fromDate: isoDate(new Date(Date.now() - 31 * 864e5)), toDate: isoDate(new Date()) });
    const cbrDate = (s) => {
      const [y, m, d] = s.split('-');
      return `${d}/${m}/${y}`;
    };
    const number = (v) => {
      if (typeof v === 'number') return v;
      if (typeof v !== 'string') return NaN;
      return Number(v.replace(/\s/g, '').replace(',', '.'));
    };
    const xmlDoc = (text) => {
      const doc = new DOMParser().parseFromString(text, 'application/xml');
      if (doc.querySelector('parsererror')) throw new Error('Invalid XML');
      return doc;
    };
    const childText = (node, name) => node.getElementsByTagName(name)[0]?.textContent?.trim() || '';
    const parseCbrCurrencies = (text) => {
      const doc = xmlDoc(text), ids = {};
      for (const item of doc.getElementsByTagName('Item')) {
        const iso = childText(item, 'ISO_Char_Code').toUpperCase();
        const id = item.getAttribute('ID');
        if (iso && id) ids[iso] = id;
      }
      if (!Object.keys(ids).length) throw new Error('CBR currency directory is empty');
      return ids;
    };
    const parseCbrHistory = (text) => {
      const doc = xmlDoc(text);
      const records = [...doc.getElementsByTagName('Record')];
      const history = records.map((r) => {
        const [d, m, y] = (r.getAttribute('Date') || '').split('.');
        const nominal = number(childText(r, 'Nominal'));
        const value = number(childText(r, 'Value'));
        return { date: `${y}-${m}-${d}`, rate: Number.isFinite(nominal) && nominal > 0 && Number.isFinite(value) && value > 0 ? value / nominal : NaN };
      }).filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.rate) && p.rate > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (!records.length || !history.length) throw new Error('CBR history is empty or invalid');
      return history;
    };
    const cbrIds = async () => {
      const data = await cachedDaily('fx:cbr:directory', 'https://www.cbr.ru/scripts/XML_valFull.asp', 'text', parseCbrCurrencies);
      return parseCbrCurrencies(data);
    };
    const cbrSeries = async (currency) => {
      const { fromDate, toDate } = dateRange();
      const ids = await cbrIds();
      if (!alive) return null;
      const id = ids[currency];
      if (!id) throw new Error(`CBR has no ISO mapping for ${currency}`);
      const url = `https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=${encodeURIComponent(cbrDate(fromDate))}&date_req2=${encodeURIComponent(cbrDate(toDate))}&VAL_NM_RQ=${encodeURIComponent(id)}`;
      const data = await cachedDaily(`fx:cbr:${currency}`, url, 'text', parseCbrHistory);
      return parseCbrHistory(data);
    };
    const parseBcraHistory = (data, currency = 'ARS') => {
      if (!data || !Array.isArray(data.results)) throw new Error('Invalid BCRA response');
      const history = data.results.map((day) => {
        const details = day.detalle || [];
        // /Cotizaciones/USD identifies the requested USD quote; tipoCotizacion is ARS per USD.
        const detail = details.find((x) => String(x.codigoMoneda || '').toUpperCase() === 'USD');
        if (!detail) throw new Error('BCRA USD quote is missing');
        // Cotizaciones/USD reports ARS per USD in tipoCotizacion.
        const rate = currency === 'ARS' ? number(detail?.tipoCotizacion) : number(detail?.tipoPase);
        return { date: day.fecha, rate };
      }).filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.rate) && p.rate > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (!history.length) throw new Error('BCRA history is empty or invalid');
      return history;
    };
    // BCRA validates fechaHasta against the calendar date in Argentina, not the
    // device's local date. A phone ahead of Argentina (e.g. UTC+7) can otherwise
    // request tomorrow and receive "La fecha no puede ser mayor al día actual".
    const bcraDateRange = () => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Argentina/Buenos_Aires',
        year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date());
      const part = (type) => parts.find((item) => item.type === type)?.value || '';
      const toDate = `${part('year')}-${part('month')}-${part('day')}`;
      const [year, month, day] = toDate.split('-').map(Number);
      const from = new Date(Date.UTC(year, month - 1, day) - 31 * 864e5);
      const fromDate = `${from.getUTCFullYear()}-${String(from.getUTCMonth() + 1).padStart(2, '0')}-${String(from.getUTCDate()).padStart(2, '0')}`;
      return { fromDate, toDate };
    };
    const bcraSeries = async () => {
      const { fromDate, toDate } = bcraDateRange();
      const url = `https://api.bcra.gob.ar/estadisticascambiarias/v1.0/Cotizaciones/USD?fechaDesde=${fromDate}&fechaHasta=${toDate}`;
      const data = await cachedDaily('fx:bcra:USD', url, 'json', (data) => parseBcraHistory(data, 'ARS'));
      return parseBcraHistory(data, 'ARS');
    };
    const parseCsv = (text) => {
      const rows = [];
      let row = [], cell = '', quoted = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = !quoted;
        else if (ch === ',' && !quoted) { row.push(cell); cell = ''; }
        else if ((ch === '\n' || ch === '\r') && !quoted) {
          if (cell || row.length) { row.push(cell); rows.push(row); }
          row = []; cell = '';
          if (ch === '\r' && text[i + 1] === '\n') i++;
        } else cell += ch;
      }
      if (cell || row.length) { row.push(cell); rows.push(row); }
      return rows;
    };
    const parseBanrepHistory = (text) => {
      const rows = parseCsv(String(text).replace(/^\uFEFF/, ''));
      if (rows.length < 2) throw new Error('Empty BanRep response');
      const headers = rows[0].map((v) => v.trim().toLowerCase().replace(/^\ufeff/, ''));
      const dateIndex = headers.findIndex((v) => ['fecha', 'time_period', 'time period', 'periodo'].includes(v));
      const valueIndex = headers.findIndex((v) => ['valor', 'obs_value', 'obs value', 'observation_value'].includes(v));
      if (dateIndex < 0 || valueIndex < 0) throw new Error(`Unknown BanRep CSV schema: ${headers.join(',')}`);
      const history = rows.slice(1).map((r) => ({ date: String(r[dateIndex] || '').trim(), rate: number(r[valueIndex]) }))
        .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.rate) && p.rate > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (!history.length) throw new Error('BanRep history is empty or invalid');
      return history;
    };
    const banrepSeries = async () => {
      const { fromDate, toDate } = dateRange();
      const url = `https://totoro.banrep.gov.co/sdmx/rest/data/BANREP.CIE,DF_TRM,1.0/?startPeriod=${fromDate}&endPeriod=${toDate}&dimensionAtObservation=TIME_PERIOD&detail=full&format=csv`;
      // TRM is a daily fixing, but the API can publish/revise the latest observation during the day.
      // A per-device once-a-day cache let desktop preview and Android retain different latest fixings.
      // Use a short bounded cache and include the requested date range so both clients refresh promptly.
      const data = await cachedText('fx:banrep:TRM', url, 60 * 60_000, parseBanrepHistory);
      return { history: parseBanrepHistory(data.text), fresh: fresh(data) };
    };
    const toMap = (series) => new Map(series.map((p) => [p.date, p.rate]));
    const load = every(60 * 60_000, async () => {
      if (!alive) return false;
      const currencies = [...new Set([base, ...syms])];
      const series = new Map();
      const sourceFor = new Map();
      const observationDateFor = new Map();
      const failures = new Set();
      let retryNeeded = false;
      const usdMap = new Map();
      const valueAt = (map, date) => {
        if (map === usdMap) return 1;
        let value;
        for (const [day, rate] of map) {
          if (day > date) break;
          value = rate;
        }
        return value;
      };
      series.set('USD', usdMap);
      sourceFor.set('USD', 'USD');

      const renderRows = () => {
      const allDates = [...new Set([...series.values()].flatMap((map) => [...map.keys()]))].sort();
      const rows = [];
      const sources = new Set();
      if (![...series.values()].some((map) => map.size > 0)
        && currencies.some((currency) => currency !== 'USD')
        && currencies.filter((currency) => currency !== 'USD').every((currency) => !['RUB', 'ARS', 'COP'].includes(currency))) {
        if (alive) { list.replaceChildren(h('div', 'empty', t('w.ratesUnavailable'))); subtitle.textContent = ''; }
        return;
      }
      for (const symbol of syms) {
        const baseMap = series.get(base), quoteMap = series.get(symbol);
        const points = [];
        if (baseMap && quoteMap) {
          for (const date of allDates) {
            const baseUsd = valueAt(baseMap, date);
            const quoteUsd = valueAt(quoteMap, date);
            if (Number.isFinite(baseUsd) && baseUsd > 0 && Number.isFinite(quoteUsd) && quoteUsd > 0) {
              points.push({ date, rate: base==='KRW' ? quoteUsd/baseUsd : baseUsd/quoteUsd });
            }
          }
        }
        const last = points[points.length - 1]?.rate;
        // Compare only dates when both legs have a fresh observation. Carrying one
        // currency forward across dates published only by the other can make unrelated
        // pairs inherit the same percentage change (especially when RUB is the base).
        // USD is the fixed reference leg, so the other currency's observation dates apply.
        let pairDates = [];
        if (baseMap && quoteMap) {
          if (baseMap === usdMap) pairDates = [...quoteMap.keys()];
          else if (quoteMap === usdMap) pairDates = [...baseMap.keys()];
          else {
            const quoteDates = new Set(quoteMap.keys());
            pairDates = [...baseMap.keys()].filter((date) => quoteDates.has(date));
          }
          pairDates.sort();
        }
        const pairPoints = [];
        for (const date of pairDates) {
          const baseUsd = valueAt(baseMap, date);
          const quoteUsd = valueAt(quoteMap, date);
          if (Number.isFinite(baseUsd) && baseUsd > 0 && Number.isFinite(quoteUsd) && quoteUsd > 0) {
            pairPoints.push(base==='KRW' ? quoteUsd/baseUsd : baseUsd/quoteUsd);
          }
        }
        const pairLast = pairPoints[pairPoints.length - 1];
        const pairPrev = pairPoints[pairPoints.length - 2];
        const change = Number.isFinite(pairLast) && Number.isFinite(pairPrev) && pairPrev !== 0
          ? pctSpan(((pairLast - pairPrev) / pairPrev) * 100)
          : h('span', 'chg', '—');
        const values = pairPoints;
        const canvas = h('canvas', 'fx-sp');
        const row = h('div', 'fx-i', h('b', null, base==='KRW'?'1 '+symbol:symbol), h('span', 'fx-v', (base==='KRW'&&last?'₩':'')+fmtNum(last)), change, canvas);
        const pairSources = [base, symbol].filter((currency) => sourceFor.has(currency) && sourceFor.get(currency) !== 'USD')
          .map((currency) => `${sourceFor.get(currency)} · ${observationDateFor.get(currency) || ''}`);
        const source = points.length ? [...new Set(pairSources)].join(' + ') : '';
        if (source) sources.add(source);
        row.title = source || (failures.has(base) || failures.has(symbol) ? tp('Provider disabled or pair unavailable') : tp('No rate data'));
        if (values.length > 1) requestAnimationFrame(() => sparkLine(canvas, values, last >= values[0] ? '#22c55e' : '#ef4444'));
        rows.push(row);
      }
      if (!alive) return;
      list.replaceChildren(...(rows.length ? rows : [h('div', 'empty', t('w.ratesUnavailable'))]));
      subtitle.textContent = (base==='KRW'?'':word('daily')+' · ')+[...sources].join(' | ');
      };



      const required = currencies.filter((currency) => currency !== 'USD');
      const ordinary = required.filter((currency) => !['RUB', 'ARS', 'COP'].includes(currency));
      if (ordinary.length) {
        try {
          const { fromDate } = dateRange();
          const url = `https://api.frankfurter.dev/v1/${fromDate}..?base=USD&symbols=${ordinary.join(',')}`;
          let data;
          try {
            data = await cached(`fx:USD:${ordinary.sort().join(',')}`, url, 60 * 60_000);
          } catch (error) {
            // Older versions cached rates in the widget's original base-currency format.
            // Convert that legacy history to USD-relative rates instead of treating it as a USD response.
            const legacy = store.get(`nc:fx:${base}:${syms}`, null);
            const legacyRates = legacy?.data?.rates;
            if (!legacyRates) throw error;
            if (base === 'USD') data = legacy.data;
            else {
              const rates = {};
              // A widget that lists neither USD nor a central-bank currency cached no USD quote. Its pairs are all
              // between the base and the ordinary currencies, so the base stands in for USD: the ratios between them,
              // which are all the rows show, come out the same. Nothing USD-relative is made up for any other case.
              const baseBridge = !currencies.includes('USD') && ordinary.length === required.length;
              for (const date of Object.keys(legacyRates).sort()) {
                const quoted = Number(legacyRates[date]?.USD);
                const usdPerBase = Number.isFinite(quoted) && quoted > 0 ? quoted : baseBridge ? 1 : NaN;
                if (!Number.isFinite(usdPerBase) || usdPerBase <= 0) continue;
                const dayRates = {};
                for (const currency of ordinary) {
                  const unitsPerBase = currency === base ? 1 : Number(legacyRates[date]?.[currency]);
                  if (Number.isFinite(unitsPerBase) && unitsPerBase > 0) dayRates[currency] = unitsPerBase / usdPerBase;
                }
                if (Object.keys(dayRates).length) rates[date] = dayRates;
              }
              if (!Object.keys(rates).length) throw error;
              data = { rates };
            }
            retryNeeded = true;
          }
          if (!alive) return false;
          if (!fresh(data)) retryNeeded = true;
          const dates = Object.keys(data?.rates || {}).sort();
          for (const currency of ordinary) {
            const map = new Map();
            for (const date of dates) {
              const unitsPerUsd = Number(data.rates[date]?.[currency]);
              if (Number.isFinite(unitsPerUsd) && unitsPerUsd > 0) map.set(date, 1 / unitsPerUsd);
            }
            if (map.size) {
              const dates = [...map.keys()];
              series.set(currency, map);
              sourceFor.set(currency, 'ECB');
              observationDateFor.set(currency, dates[dates.length - 1]);
            }
            else { failures.add(currency); retryNeeded = true; }
          }
        } catch (_) { ordinary.forEach((currency) => failures.add(currency)); retryNeeded = true; }
      }
      if (!alive) return false;

      if (currencies.includes('RUB') && useCbr) {
        try {
          const history = await cbrSeries('USD');
          if (!alive) return false;
          if (!dailyFresh('fx:cbr:directory') || !dailyFresh('fx:cbr:USD')) retryNeeded = true;
          const map = toMap((history || []).map((p) => ({ date: p.date, rate: 1 / p.rate })));
          if (map.size) { series.set('RUB', map); sourceFor.set('RUB', 'CBR'); observationDateFor.set('RUB', history[history.length - 1]?.date); } else { failures.add('RUB'); retryNeeded = true; }
        } catch (_) { failures.add('RUB'); retryNeeded = true; }
      } else if (currencies.includes('RUB')) failures.add('RUB');
      if (!alive) return false;

      if (currencies.includes('ARS') && useBcra) {
        try {
          const history = await bcraSeries();
          if (!alive) return false;
          if (!dailyFresh('fx:bcra:USD')) retryNeeded = true;
          const map = toMap(history.map((p) => ({ date: p.date, rate: 1 / p.rate })));
          if (map.size) { series.set('ARS', map); sourceFor.set('ARS', 'BCRA'); observationDateFor.set('ARS', history[history.length - 1]?.date); } else { failures.add('ARS'); retryNeeded = true; }
        } catch (_) { failures.add('ARS'); retryNeeded = true; }
      } else if (currencies.includes('ARS')) failures.add('ARS');
      if (!alive) return false;

      if (currencies.includes('COP') && useBanrep) {
        try {
          const result = await banrepSeries();
          if (!alive) return false;
          if (!result.fresh) retryNeeded = true;
          const history = result.history;
          const map = toMap(history.map((p) => ({ date: p.date, rate: 1 / p.rate })));
          if (map.size) { series.set('COP', map); sourceFor.set('COP', 'TRM'); observationDateFor.set('COP', history[history.length - 1]?.date); } else { failures.add('COP'); retryNeeded = true; }
        } catch (_) { failures.add('COP'); retryNeeded = true; }
      } else if (currencies.includes('COP')) failures.add('COP');
      if (!alive) return false;
      // Match the original Exchange widget: render once, after all requested rate sources have settled.
      // Keep the previous DOM visible while providers load so optional currencies never flash as unavailable.
      renderRows();

      return !retryNeeded;
    });
    return { update: load, destroy() { alive = false; } };
  },
};

W.crypto = {
  needs: ['tick'],
  create(box, { o }) {
    const coins = lines(o.coins, ['bitcoin', 'ethereum', 'solana']).map((s) => s.toLowerCase()).slice(0, 8);
    const cur = (o.currency || 'usd').toLowerCase();
    const list = h('div', 'fx-list', h('div', 'empty', t('w.loading')));
    box.append(h('div', 'w-title', tp('Crypto'), h('span', 'w-sub', cur.toUpperCase() + ' · 24 h · 7 d')), list);
    const load = every(5 * 60_000, async () => {
      try {
        const d = await cached(`cg:${cur}:${coins}`, `https://api.coingecko.com/api/v3/coins/markets?vs_currency=${cur}&ids=${coins.join(',')}&sparkline=true&price_change_percentage=24h`, 5 * 60_000);
        list.replaceChildren(...d.map((c) => {
          const cv = h('canvas', 'fx-sp');
          const series = c.sparkline_in_7d?.price || [];
          requestAnimationFrame(() => sparkLine(cv, series, (c.price_change_percentage_24h ?? 0) >= 0 ? '#22c55e' : '#ef4444'));
          return h('div', 'fx-i', h('b', null, (c.symbol || '').toUpperCase()), h('span', 'fx-v', fmtNum(c.current_price)), pctSpan(c.price_change_percentage_24h ?? 0), cv);
        }));
        return fresh(d);
      } catch (_) { list.replaceChildren(h('div', 'empty', t('w.pricesUnavailable'))); return false; }
    });
    return { update: load };
  },
};

const stockText = source => I18n?.tc(source) ?? source;
const quotePercent = n => (n > 0 ? '+' : '') + (n || 0).toFixed(2) + '%';
const stockName = q => ((I18n?.getLang?.() || 'en').startsWith('zh') ? q.name : q.englishName || q.name) || q.code;

// Rotate the cached watchlist independently of the feed. A price refresh must
// neither restart the five seconds nor move the controls under a finger.
function stockSlides(box, page, at, { priceText, quoteColor, detail, old, staleText, drawTile }) {
  const symbol = h('b', 'sc-symbol'), price = h('strong', 'sc-price'), pct = h('span', 'sc-percent');
  const values = h('div', 'sc-values', symbol, price, pct);
  values.dir = 'ltr';
  const note = h('span', 'sc-note'), count = h('span', 'sc-count');
  const pause = h('button', 'sc-pause', icon('pause'));
  const next = h('button', 'sc-next', count, icon('chevron-right'));
  const view = h('div', 'sc-slide', values, note, pause, next);
  const empty = h('div', 'empty', t('w.loading'));
  view.setAttribute('role', 'group');
  view.setAttribute('aria-label', stockText('Stocks'));
  const pauseLabel = () => {
    pause.title = stockText(paused ? 'Resume' : 'Pause') + ' · ' + stockText('One stock every 5 seconds');
    pause.setAttribute('aria-label', pause.title);
  };
  view.hidden = true;
  box.append(view, empty);
  let quotes = [], index = 0, paused = false, failed = false, timer;
  pauseLabel();
  // Keep the graph independent from the sliding text. Clear it synchronously
  // on a symbol change, and never paint another symbol's pending response.
  const canvas = h('canvas'), hint = h('span', 'sc-trend-hint'), range = h('span', 'sc-trend-range');
  const trend = h('div', 'sc-trend', canvas, hint, range);
  canvas.setAttribute('role', 'img');
  view.append(trend);
  const history = new Map();
  let disposed = false;
  function showTrend() {
    const q = quotes[index];
    const tablet = Math.min(innerWidth, innerHeight) >= TABLET_MIN_PX;
    const show = !!q && tablet && at.h >= 2 && box.clientHeight >= 132 && box.clientWidth >= 106;
    view.classList.toggle('with-trend', show);
    trend.hidden = !show;
    if (!show) return;
    const key = q.code + '/' + (q.session || '');
    const entry = history.get(key) || { next: 0 };
    const pts = entry.data?.points;
    const ready = pts?.length > 0;
    canvas.hidden = !ready;
    hint.hidden = !!ready;
    if (ready) {
      drawTile({ canvas }, { ...q, ...entry.data }, true);
      const time = point => String(point[0]).replace(/^(\d\d)(\d\d)$/, '$1:$2');
      const end = time(pts[pts.length - 1]);
      const span = time(pts[0]) === end ? end : time(pts[0]) + ' – ' + end;
      const zone = { US: 'ET', KR: 'KST' }[q.market];
      range.textContent = entry.error ? word('old') : [span, zone].filter(Boolean).join(' ');
      canvas.setAttribute('aria-label', [symbol.textContent, stockText('Intraday charts'), entry.data.date, span].filter(Boolean).join(' · '));
    } else {
      hint.textContent = t(entry.error ? 'w.pricesUnavailable' : 'w.loading');
      range.textContent = '';
    }
    if (entry.pending || entry.next > Date.now() || document.hidden || pages[curPage] !== page ||
        document.body.classList.contains('night') || box.closest('.stack-item:not(.active)')) return;
    entry.pending = true;
    history.set(key, entry);
    api('/stocks/minutes?code=' + encodeURIComponent(q.code), 'GET', 14000).then(data => {
      if (!Array.isArray(data.points) || !data.points.length) throw new Error();
      entry.data = data;
      entry.error = !!data.error;
    }).catch(() => { entry.error = true; }).finally(() => {
      entry.pending = false;
      entry.next = Date.now() + (q.session === 'overnight' ? 5000 : 30000);
      if (!disposed && quotes[index]?.code === q.code && quotes[index].session === q.session) showTrend();
    });
  }

  function schedule() {
    clearTimeout(timer);
    if (paused || quotes.length < 2) return;
    timer = setTimeout(() => {
      if (document.hidden || document.body.classList.contains('night') || pages[curPage] !== page ||
          box.closest('.stack-item:not(.active)') || view.matches(':active') || next.matches(':focus-visible')) {
        schedule();
      } else step(1);
    }, 5000);
  }
  function render(direction = 0) {
    const q = quotes[index];
    if (!q) return;
    symbol.textContent = q.code.slice(2).toUpperCase();
    symbol.title = stockName(q);
    price.textContent = priceText(q);
    pct.textContent = quotePercent(q.changePct);
    pct.style.color = quoteColor(q.changePct);
    const stale = failed || old(q);
    const session = q.session && t('s.stocks.' + q.session);
    const delay = q.delayMinutes && t('s.stocks.delay', { n: q.delayMinutes });
    note.textContent = stale ? [session, word('old')].filter(Boolean).join(' · ') : [session, session && !q.trading && t('s.stocks.closed'), delay].filter(Boolean).join(' · ') || t('s.stocks.delayed');
    note.classList.toggle('old', !!stale);
    note.title = [failed && staleText, detail(q)].filter(Boolean).join(' · ') || note.textContent;
    note.setAttribute('aria-label', note.title);
    const single = quotes.length === 1;
    view.classList.toggle('single', single);
    pause.hidden = next.hidden = single;
    count.textContent = (index + 1) + '/' + quotes.length;
    next.setAttribute('aria-label', stockText('Next stock') + ' · ' + count.textContent);
    showTrend();
    fit();
    if (direction && values.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      values.animate([{ transform: 'translateX(' + direction * 18 + 'px)', opacity: .25 },
        { transform: 'none', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.72,.24,1)' });
    }
  }
  function fit() {
    // Keep the currency, decimals and sign together even for long local prices.
    if (!view.clientWidth) return;
    for (const el of [symbol, price, pct]) el.style.fontSize = '';
    for (const el of [symbol, price, pct]) {
      if (el.scrollWidth > el.clientWidth && el.clientWidth)
        el.style.fontSize = parseFloat(getComputedStyle(el).fontSize) * el.clientWidth / el.scrollWidth + 'px';
    }
  }
  function step(by) {
    if (quotes.length < 2) return;
    index = (index + by + quotes.length) % quotes.length;
    render(by);
    schedule();
  }
  next.onclick = () => step(1);
  view.onkeydown = e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    step(e.key === 'ArrowLeft' ? -1 : 1);
  };
  pause.onclick = () => {
    paused = !paused;
    pause.replaceChildren(icon(paused ? 'play' : 'pause'));
    pauseLabel();
    schedule();
  };
  const ro = new ResizeObserver(() => { showTrend(); fit(); });
  ro.observe(view);
  return {
    update(data, error) {
      failed = error;
      const previous = quotes[index]?.code;
      const wasMultiple = quotes.length > 1;
      if (data.length || !failed) {
        quotes = data;
        for (const key of history.keys()) {
          if (!quotes.some(q => q.code + '/' + (q.session || '') === key)) history.delete(key);
        }
      }
      index = Math.max(0, quotes.findIndex(q => q.code === previous));
      view.hidden = !quotes.length;
      empty.hidden = !view.hidden;
      if (view.hidden) empty.textContent = t(failed ? 'w.pricesUnavailable' : 's.stocks.empty');
      render();
      if (wasMultiple !== (quotes.length > 1) || previous !== quotes[index]?.code) schedule();
    },
    destroy() { disposed = true; clearTimeout(timer); ro.disconnect(); history.clear(); },
  };
}

W.stocks = {
  needs: ['tick'],
  create(box, { o, page, at }) {
    const greenUp = o.colours === 'green-up';
    const light = document.body.dataset.theme === 'white';
    const green = light ? '#137442' : '#22c55e', red = light ? '#b92d3b' : '#ff737b';
    const upColor = greenUp ? green : red;
    const downColor = greenUp ? red : green;
    const quoteColor = pct => pct > 0 ? upColor : pct < 0 ? downColor : 'var(--muted)';
    const staleText = stockText('Some data may be stale');
    const chartMode = (o.mode || 'list') === 'chart';
    const format = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 6 });
    const status = h('span', chartMode ? 'w-sub sc-status' : 'w-sub sc-list-status');
    status.setAttribute('role', 'status');
    const grid = h('div', chartMode ? 'sc-grid' : 'fx-list', h('div', 'empty', t('w.loading')));
    grid.tabIndex = 0;
    grid.setAttribute('aria-label', stockText('Stocks'));
    grid.setAttribute('role', 'region');
    const slideMode = o.mode === 'slide';
    if (!slideMode) box.append(chartMode ? status : h('div', 'w-title', stockText('Stocks'), status), grid);
    const dims = /^(\d+)\s*[*x×]\s*(\d+)$/.exec(String(o.chartGrid || '').trim());
    const cols = Math.min(5, Math.max(1, Number(dims?.[2] || o.chartCount) || 2));
    const rows = Math.min(5, Math.max(1, Number(dims?.[1]) || 1));
    let tiles = [], failed = false, loading = false, destroyed = false;
    const updateStatus = () => {
      const stale = failed || tiles.some(tile => tile.q.err);
      status.textContent = stale ? staleText : chartMode ? '' : t('s.stocks.delayed');
      status.hidden = !status.textContent;
    };
    const priceText = q => (q.market === 'US' ? '$' : q.market === 'KR' ? '₩' : '') + format.format(q.price);
    function age(q) {
      if (!/(Z|[+-]\d\d:?\d\d)$/.test(q.time||'')) return null;
      const elapsed = agentClock()-Date.parse(q.time);
      return Number.isFinite(elapsed) && elapsed>=0 ? Math.floor(elapsed/60000) : null;
    }
    const old = q => q.trading && age(q) > (q.delayMinutes||0)+2;
    const detail = q => {
      // Keep the exchange wall clock from the supplied offset. The Mac and the panel may be in another zone.
      const stamp = /^(\d{4})-?(\d{2})-?(\d{2})[T ]?(\d{2}):?(\d{2})/.exec(q.time || '');
      const time = stamp ? `${stamp[2]}/${stamp[3]} ${stamp[4]}:${stamp[5]}` : '';
      const session = q.session ? t('s.stocks.' + q.session) + (q.trading ? '' : ' ' + t('s.stocks.closed')) : '';
      const zone = time ? ({ US: 'ET', KR: 'KST', HK: 'HKT', A: 'CST' })[q.market] : '';
      const delay = q.delayMinutes ? t('s.stocks.delay', { n: q.delayMinutes }) : '';
      const minutes = age(q);
      const elapsed = q.trading && minutes>0 ? minutes+word('mins')+' '+word('ago') : '';
      return [session, time && [time, zone].filter(Boolean).join(' '), delay, elapsed, old(q)?word('old'):''].filter(Boolean).join(' · ');
    };
    const drawTile = (tile, q, compact = false) => {
      const [ctx, w, hh, dpr] = sizeCanvas(tile.canvas);
      const W2 = w, H2 = hh;
      ctx.clearRect(0, 0, W2, H2);
      // frame: the day's open as baseline; prices scale to the data with padding
      const pts = q.points || [];
      if (pts.length === 1 && !q.err) {
        // Only one trade has arrived. Do not invent a horizontal price history.
        ctx.fillStyle = q.changePct ? quoteColor(q.changePct) : getComputedStyle(tile.canvas).color;
        ctx.beginPath();
        ctx.arc(W2 / 2, H2 / 2, 3 * dpr, 0, 2 * Math.PI);
        ctx.fill();
        return;
      }
      if (pts.length < 2) {
        // visible reason instead of a blank tile
        ctx.fillStyle = '#888';
        ctx.font = `${11 * dpr}px system-ui`;
        ctx.textAlign = 'center';
        ctx.fillText(q.err ? t('w.offline') : pts.length ? t('w.pricesUnavailable') : t('w.loading'), W2 / 2, H2 / 2);
        return;
      }
      const prices = pts.map((p) => p[1]);
      const open = prices[0];
      // prevClose is the 0% baseline; the scale must include it and the last price
      const prev = q.prevClose > 0 ? q.prevClose : open;
      const last = prices[prices.length - 1];
      const lo = Math.min(...prices, compact ? open : prev), hi = Math.max(...prices, compact ? open : prev);
      const span = (hi - lo) || Math.abs(hi) * 0.001 || 1;
      const pad = H2 * 0.10;
      const up = last >= prev;
      const col = compact ? (q.changePct ? quoteColor(q.changePct) : getComputedStyle(tile.canvas).color) : up ? upColor : downColor;
      if (!compact) {
        // grid lines (3 horizontal)
        ctx.strokeStyle = 'rgba(128,128,128,0.18)';
        ctx.lineWidth = 1;
        for (let i = 1; i < 3; i++) {
          const y = pad + ((H2 - pad * 2) * i) / 3;
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W2, y); ctx.stroke();
        }
        // 0% baseline (yesterday's close) dashed
        const oy = pad + (H2 - pad * 2) * (1 - (prev - lo) / span);
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(128,128,128,0.45)';
        ctx.beginPath(); ctx.moveTo(0, oy); ctx.lineTo(W2, oy); ctx.stroke();
        ctx.setLineDash([]);
      }
      // x mapping: by clock time on the market's full-day axis, so a
      // half-day chart only fills the left part (like 同花顺). Codes:
      // sh/sz = A-shares (09:15 auction .. 15:30), hk = 09:30..16:00,
      // anything else falls back to index-based spread.
      const t0 = String(pts[0][0] || '');
      let total = 0, elapsed = (i) => i;
      if (!compact && t0.length === 4 && /^\d{4}$/.test(t0)) {
        const mins = (s) => ((+s.slice(0, 2)) * 60 + (+s.slice(2)));
        if (/^(sh|sz)/.test(String(q.code || ''))) {
          const start = mins('0915');               // auction included
          total = mins('1530') - start;             // to 15:30 after-hours
          elapsed = (i) => mins(pts[i][0]) - start;
        } else if (/^hk/.test(String(q.code || ''))) {
          const start = mins('0930');
          total = mins('1600') - start;
          elapsed = (i) => mins(pts[i][0]) - start;
        }
      }
      const n = pts.length;
      const x = (i) => (total > 0
        ? (elapsed(i) / total) * W2
        : (i / (n - 1)) * W2);
      const y = (p) => hi === lo ? H2 / 2 : pad + (H2 - pad * 2) * (1 - (p - lo) / span);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8 * dpr;
      ctx.lineJoin = "round";
      ctx.beginPath();
      pts.forEach(([t, p], i) => {
        const px = x(i), py = y(p);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
      // fill between the line and the 0% baseline (prevClose), gradient fading down
      ctx.lineTo(x(n - 1), y(prev));
      ctx.lineTo(x(0), y(prev));
      ctx.closePath();
      const g = ctx.createLinearGradient(0, pad, 0, H2);
      const c = ((compact ? q.changePct >= 0 : up) !== greenUp) ? '239,68,68' : '34,197,94';
      g.addColorStop(0, `rgba(${c},0.22)`);
      g.addColorStop(1, `rgba(${c},0.03)`);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x(n - 1) - 2 * dpr, y(last), 2.4 * dpr, 0, 2 * Math.PI);
      ctx.fillStyle = col;
      ctx.fill();
    };
    const slides = slideMode && stockSlides(box, page, at, { priceText, quoteColor, detail, old, staleText, drawTile });
    function updateTile(tile, q) {
      tile.q = { ...tile.q, ...q };
      tile.name.textContent = stockName(q);
      tile.value.textContent = priceText(q);
      tile.pct.textContent = quotePercent(q.changePct);
      tile.pct.style.color = quoteColor(q.changePct);
      tile.info.textContent = detail(q);
      tile.info.classList.toggle('old',!!old(q));
      tile.close.textContent = q.regularPrice > 0 && ['post', 'pre', 'overnight'].includes(q.session)
        ? t('s.stocks.daily') + ' ' + priceText({ ...q, price: q.regularPrice }) : '';
      tile.change.textContent = Number.isFinite(q.change) ? (q.change > 0 ? '+' : '') + format.format(q.change) : '';
      tile.change.style.color = tile.pct.style.color;
    }
    function createTile(q, chart) {
      const symbol = h('b', 'sc-symbol', q.code.slice(2).toUpperCase());
      const name = h('span', 'sc-name');
      const value = h('strong', 'fx-v');
      const pct = h('b', 'sc-pct');
      const change = h('span', 'fx-c');
      const info = h('div', 'sc-info');
      const close = h('div', 'sc-close');
      const canvas = chart ? h('canvas') : null;
      const range = h('div', 'sc-range');
      const cell = h('div', chart ? 'sc-tile' : 'fx-i', h('div', 'sc-h', symbol, name),
        h('div', 'sc-numbers', value, pct, change), info, close);
      if (chart) {
        canvas.setAttribute('aria-hidden', 'true');
        cell.append(canvas, range);
      }
      const tile = { cell, name, value, pct, change, info, close, canvas, range, q, next: 0 };
      updateTile(tile, q);
      return tile;
    }
    async function loadMinutes(tile) {
      if (!tile.canvas || tile.next > Date.now()) return;
      tile.next = Date.now() + 30000;
      try {
        const m = await api('/stocks/minutes?code=' + encodeURIComponent(tile.q.code), 'GET', 14000);
        if (!Array.isArray(m.points) || !m.points.length) throw new Error();
        const time = p => String(p[0]).replace(/^(\d\d)(\d\d)$/, '$1:$2');
        const points = m.points;
        tile.q = { ...tile.q, points, prevClose: Number(m.prevClose) || tile.q.prevClose, err: Boolean(m.error) };
        const date = String(m.date || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3');
        tile.range.replaceChildren(h('span', null, time(points[0])), h('span', null, date), h('span', null, time(points[points.length - 1])));
      } catch (_) { tile.q.err = true; }
      if (!destroyed && tiles.includes(tile)) {
        updateStatus();
        drawTile(tile, tile.q);
      }
    }
    function layout() {
      if (chartMode) {
        const across = Math.min(cols, Math.max(tiles.length, 1), Math.max(1, Math.floor((grid.clientWidth + 8) / 162)));
        const down = Math.min(rows, Math.ceil(tiles.length / across) || 1);
        grid.style.gridTemplateColumns = `repeat(${across}, minmax(0, 1fr))`;
        grid.style.gridAutoRows = `minmax(168px, calc((100% - ${(down - 1) * 8}px) / ${down}))`;
      }
      for (const tile of tiles) if (tile.canvas) drawTile(tile, tile.q);
    }
    const load = every(5000, async () => {
      if (loading || destroyed) return;
      loading = true;
      try {
        const d = await api('/stocks', 'GET', 14000);
        if (destroyed) return;
        const quotes = d.quotes || [];
        failed = Boolean(d.error);
        if (slides) return slides.update(quotes, failed);
        if (!quotes.length) {
          if (!failed || !tiles.length) {
            tiles = [];
            grid.replaceChildren(h('div', 'empty', t(failed ? 'w.pricesUnavailable' : 's.stocks.empty')));
          }
        } else if (tiles.length === quotes.length && tiles.every((tile, i) => tile.q.code === quotes[i].code && Boolean(tile.canvas) === Boolean(chartMode || d.singleChart))) {
          tiles.forEach((tile, i) => updateTile(tile, quotes[i]));
        } else {
          const single = !chartMode && quotes.length === 1 && d.singleChart;
          grid.classList.toggle('sc-single', Boolean(single));
          tiles = quotes.map(q => createTile(q, chartMode || single));
          grid.replaceChildren(...tiles.map(tile => tile.cell));
          layout();
        }
        for (const tile of tiles) loadMinutes(tile);
      } catch (_) {
        failed = true;
        if (slides) return slides.update([], true);
        if (!tiles.length) grid.replaceChildren(h('div', 'empty', t('w.offline')));
      } finally {
        loading = false;
        if (!destroyed && !slides) updateStatus();
      }
    });
    if (slides) return { update: load, destroy() { destroyed = true; slides.destroy(); } };
    const ro = new ResizeObserver(layout);
    ro.observe(grid);
    return { update: load, destroy() { destroyed = true; ro.disconnect(); tiles = []; } };
  },
};

// Guba (East Money stock forum): latest 10 posts for the stock configured
// on the computer; the agent fetches guba.eastmoney.com and answers /agent/guba.
W.guba = {
  needs: ['tick'],
  create(box, { o }) {
    const code = String(o.code || '002317').trim();
    if (!/^[0-9]{6}$/.test(code)) { box.append(h('div', 'empty', t('w.unavailable'))); return {}; }
    const count = Math.max(1, Math.min(15, Number(o.count) || 10));
    const list = h('div', 'gb-list', h('div', 'empty', t('w.loading')));
    list.tabIndex = 0;
    list.setAttribute('role', 'region');
    list.setAttribute('aria-label', (I18n?.tc('Stock forum') ?? 'Stock forum') + ' ' + code);
    box.append(h('div', 'w-title', (I18n?.tc('Stock forum') ?? 'Stock forum') + ' · ' + code, h('span', 'w-sub', '')), list);
    let last = '';
    const load = every(300_000, async () => {
      try {
        const d = await api('/guba?code=' + code + '&count=' + count, 'GET', 8000);
        const posts = d.posts || [];
        if (!posts.length) { last = ''; list.replaceChildren(h('div', 'empty', t('w.offline'))); return false; }
        const updated = d.updated ? new Date(d.updated).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) : '';
        box.querySelector('.w-sub').textContent = d.error === 'stale' ? [updated, t('w.offline')].filter(Boolean).join(' · ') : updated;
        const key = JSON.stringify(posts);
        if (key === last) return;
        last = key;
        list.replaceChildren(...posts.map((p) => {
          const row = h('div', 'gb-i');
          const title = h('div', 'gb-t', String(p.title || ''));
          const meta = h('div', 'gb-m');
          const when = String(p.time || '').slice(5, 16); // "11-23 22:35"
          meta.append(h('span', null, String(p.author || '').slice(0, 10)), h('span', null, when),
            h('span', null, (I18n?.tc('Reads') ?? 'Reads') + ' ' + (p.reads || 0)), h('span', null, (I18n?.tc('Comments') ?? 'Comments') + ' ' + (p.comments || 0)));
          row.append(title, meta);
          return row;
        }));
      } catch (_) { if (!last) list.replaceChildren(h('div', 'empty', t('w.offline'))); return false; }
    });
    return { update: load };
  },
};

W.image = {
  needs: ['tick'],
  create(box, { o }) {
    const url = String(o.url || '');
    const img = h('img', 'im-img');
    img.alt = '';
    img.style.objectFit = o.fit === 'contain' ? 'contain' : 'cover';
    box.append(img);
    if (o.caption) box.append(h('div', 'im-cap', o.caption));
    if (!/^https?:\/\//i.test(url)) { box.replaceChildren(h('div', 'empty', t('w.setImageUrl'))); return {}; }
    img.onerror = () => box.classList.add('err');
    img.onload = () => box.classList.remove('err');
    const mins = Number(o.minutes) || 0;
    // Fragments stay last: a timestamp after # never reaches the image server.
    const hash = url.indexOf('#'), address = hash < 0 ? url : url.slice(0, hash), fragment = hash < 0 ? '' : url.slice(hash);
    const load = every(mins > 0 ? mins * 60_000 : 1e12, () => { img.src = mins > 0 ? address + (address.includes('?') ? '&' : '?') + '_t=' + Date.now() + fragment : url; });
    return { update: load };
  },
};
