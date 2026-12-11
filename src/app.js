// My TV pour Mac — écrans, données du serveur IPTV, favoris, historique, réglages.
'use strict';

// ---------- outils ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const icon = (id) => `<svg><use href="#${id}"/></svg>`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
const fmtClock = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

// pont vers le Mac (absent quand la page est ouverte dans un navigateur, pour les essais)
const Mac = window.mac || {
  isMac: false,
  cacheGet: async (k) => localStorage.getItem('cache.' + k),
  cacheSet: async (k, v) => { try { localStorage.setItem('cache.' + k, v); } catch {} return true; },
  cacheClear: async () => { Object.keys(localStorage).filter((k) => k.startsWith('cache.')).forEach((k) => localStorage.removeItem(k)); },
  openExternal: async (u) => window.open(u, '_blank'),
  openVlc: async () => false,
  keepAwake: async () => {},
  fullscreen: async (on) => {
    if (on === true) await document.documentElement.requestFullscreen().catch(() => {});
    else if (on === false && document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    return !!document.fullscreenElement;
  },
  onFullscreen: (cb) => document.addEventListener('fullscreenchange', () => cb(!!document.fullscreenElement)),
  onMenu: () => {},
};

// ---------- stockage local ----------
const Store = {
  get(k, def) { try { const v = localStorage.getItem('mytv.' + k); return v == null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem('mytv.' + k, JSON.stringify(v)); } catch {} },
  del(k) { localStorage.removeItem('mytv.' + k); },
};

const Settings = {
  defaults: { liveFormat: 'hls', autoNext: true, refreshOnStart: true, volume: 1, muted: false, showClock: true, showBitrate: true, vodPlayer: 'auto' },
  get(k) { const s = Store.get('settings', {}); return k in s ? s[k] : this.defaults[k]; },
  set(k, v) { const s = Store.get('settings', {}); s[k] = v; Store.set('settings', s); },
};

// ---------- compte et serveur ----------
const Account = {
  get() { return Store.get('account', null); },
  list() {
    let l = Store.get('accounts', null);
    if (!l) { const a = this.get(); l = a ? [a] : []; Store.set('accounts', l); }
    return l;
  },
  // ajoute (ou met à jour) un compte et le rend actif
  set(a) {
    const id = this.id(a);
    const l = this.list();
    const i = l.findIndex((x) => this.id(x) === id);
    if (i >= 0) l[i] = a; else l.push(a);
    Store.set('accounts', l);
    Store.set('account', a);
  },
  replace(old, a) {
    const l = this.list();
    const i = l.findIndex((x) => this.id(x) === this.id(old));
    if (i >= 0) l[i] = a; else l.push(a);
    Store.set('accounts', l);
    Store.set('account', a);
  },
  remove(a) {
    Store.set('accounts', this.list().filter((x) => this.id(x) !== this.id(a)));
    if (this.get() && this.id(this.get()) === this.id(a)) Store.del('account');
  },
  clear() { Store.del('account'); },
  host(a) { try { return new URL(a.type === 'm3u' ? a.m3u : a.server).host; } catch { return ''; } },
  label(a) { return a.name || (a.type === 'm3u' ? `Playlist · ${this.host(a)}` : `${a.user} · ${this.host(a)}`); },
  id(a = this.get()) {
    if (!a) return 'none';
    const s = a.type === 'm3u' ? a.m3u : `${a.server}|${a.user}`;
    let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return 'a' + (h >>> 0).toString(36);
  },
  normServer(s) {
    s = String(s || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/(player_api|get|xmltv)\.php.*$/i, '').replace(/\/c\/?$/i, '').replace(/\/+$/, '');
    return s;
  },
  // un lien M3U « get.php?username=…&password=… » est en fait un compte Xtream
  fromM3u(link) {
    try {
      const u = new URL(link.trim());
      const user = u.searchParams.get('username'), pass = u.searchParams.get('password');
      if (!user || !pass || !u.host) return null;
      return { type: 'xtream', server: `${u.protocol}//${u.host}`, user, pass };
    } catch { return null; }
  },
};

const Api = {
  get acc() { return Account.get(); },
  base() { return this.acc.server; },
  url(action, extra = '') {
    const a = this.acc;
    const u = `${a.server}/player_api.php?username=${encodeURIComponent(a.user)}&password=${encodeURIComponent(a.pass)}`;
    return action ? `${u}&action=${action}${extra}` : u;
  },
  async fetchText(url, { tries = 3, timeout = 30000 } = {}) {
    let last;
    for (let i = 0; i < tries; i++) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeout);
      try {
        const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (r.status === 401 || r.status === 404) throw Object.assign(new Error('HTTP ' + r.status), { fatal: true, status: r.status });
        if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
        return await r.text();
      } catch (e) {
        clearTimeout(t);
        last = e;
        if (e.fatal) break;
        // serveur saturé (403/429) : attendre plus longtemps avant de réessayer
        await sleep(e.status === 403 || e.status === 429 ? 4000 * (i + 1) : 1200 * (i + 1));
      }
    }
    throw last;
  },
  async json(url, opts) {
    const txt = await this.fetchText(url, opts);
    try { return JSON.parse(txt); } catch { throw new Error('Réponse illisible du serveur'); }
  },
  call(action, extra) { return this.json(this.url(action, extra)); },
  streamUrl(kind, id, ext) {
    const a = this.acc;
    const p = `${encodeURIComponent(a.user)}/${encodeURIComponent(a.pass)}`;
    if (kind === 'live') return `${a.server}/live/${p}/${id}.ts`;
    if (kind === 'movie') return `${a.server}/movie/${p}/${id}.${ext || 'mp4'}`;
    return `${a.server}/series/${p}/${id}.${ext || 'mp4'}`;
  },
  b64(s) {
    if (!s) return '';
    try {
      const bin = atob(s);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const out = new TextDecoder('utf-8').decode(bytes).trim();
      return /[\u0000-\u0008]/.test(out) ? s : out;
    } catch { return s; }
  },
  epgCache: new Map(),
  async shortEpg(streamId) {
    if (!this.acc || this.acc.type !== 'xtream') return [];
    const hit = this.epgCache.get(streamId);
    if (hit && Date.now() - hit.t < 5 * 60000) return hit.v;
    try {
      const j = await this.json(this.url('get_short_epg', `&stream_id=${encodeURIComponent(streamId)}&limit=4`), { tries: 1, timeout: 12000 });
      const now = Date.now() / 1000;
      const v = (j.epg_listings || []).map((e) => ({
        title: this.b64(e.title), desc: this.b64(e.description),
        start: +e.start_timestamp || Date.parse(String(e.start).replace(' ', 'T')) / 1000,
        end: +e.stop_timestamp || Date.parse(String(e.end || e.stop).replace(' ', 'T')) / 1000,
      })).filter((e) => e.end > now).sort((a, b) => a.start - b.start);
      this.epgCache.set(streamId, { t: Date.now(), v });
      return v;
    } catch { return []; }
  },
};

// ---------- bibliothèque (chaînes, films, séries) ----------
const KINDS = ['live', 'movie', 'series'];
const KIND_LABEL = { live: 'Direct', movie: 'Films', series: 'Séries' };
const Lib = {
  live: { cats: [], items: [] },
  movie: { cats: [], items: [] },
  series: { cats: [], items: [] },
  loaded: false,
  updated: 0,

  find(kind, id) { return (this[kind].index || new Map()).get(String(id)); },
  setData(kind, data) {
    this[kind] = data;
    data.index = new Map(data.items.map((it) => [String(it.id), it]));
    data.adultCats = new Set(data.cats.filter((c) => Parental.isAdultName(c.name)).map((c) => c.id));
    data.byCat = new Map();
    for (const it of data.items) {
      if (!data.byCat.has(it.cat)) data.byCat.set(it.cat, []);
      data.byCat.get(it.cat).push(it);
    }
    for (const it of data.items) it._n = norm(it.name);
  },

  async fromCache() {
    const id = Account.id();
    let any = false;
    for (const k of KINDS) {
      const txt = await Mac.cacheGet(`${id}-${k}`);
      if (!txt) continue;
      try { this.setData(k, JSON.parse(txt)); any = true; } catch {}
    }
    this.updated = Store.get('updated.' + id, 0);
    return any;
  },

  async refresh(onStep) {
    const acc = Account.get();
    const id = Account.id(acc);
    if (acc.type === 'm3u') {
      onStep && onStep('Téléchargement de la playlist…', 0.2);
      const txt = await Api.fetchText(acc.m3u, { tries: 2, timeout: 90000 });
      const all = parseM3u(txt);
      for (const k of KINDS) { this.setData(k, all[k]); await Mac.cacheSet(`${id}-${k}`, JSON.stringify(all[k])); }
    } else {
      const steps = [
        ['live', 'get_live_categories', 'get_live_streams', 'Chargement des chaînes…'],
        ['movie', 'get_vod_categories', 'get_vod_streams', 'Chargement des films…'],
        ['series', 'get_series_categories', 'get_series', 'Chargement des séries…'],
      ];
      let n = 0;
      for (const [k, catAction, listAction, label] of steps) {
        onStep && onStep(label, n / 3 + 0.05);
        const cats = await Api.call(catAction).catch(() => []);
        onStep && onStep(label, n / 3 + 0.15);
        const list = await Api.call(listAction);
        const data = { cats: (Array.isArray(cats) ? cats : []).map((c) => ({ id: String(c.category_id), name: c.category_name || 'Sans nom' })), items: [] };
        const arr = Array.isArray(list) ? list : Object.values(list || {});
        data.items = arr.map((o) => xtreamItem(k, o)).filter((x) => x && x.id);
        this.setData(k, data);
        await Mac.cacheSet(`${id}-${k}`, JSON.stringify({ cats: data.cats, items: data.items.map(({ _n, ...r }) => r) }));
        n++;
        onStep && onStep(label, n / 3);
        if (App.view === k || App.view === 'home') App.render();
      }
    }
    this.updated = Date.now();
    Store.set('updated.' + id, this.updated);
    this.loaded = true;
  },
};

function xtreamItem(kind, o) {
  const year = (s) => { const m = String(s || '').match(/(19|20)\d{2}/); return m ? m[0] : ''; };
  const rating = (r) => { const v = parseFloat(r); return v > 0 ? (v > 10 ? v / 10 : v).toFixed(1).replace(/\.0$/, '') : ''; };
  if (kind === 'live') {
    const days = Math.floor(parseFloat(o.tv_archive_duration) || 0);
    const arch = ['1', 'true', 'yes'].includes(String(o.tv_archive).toLowerCase()) || days > 0;
    return { id: String(o.stream_id ?? ''), name: o.name || '', logo: o.stream_icon || '', cat: String(o.category_id ?? ''),
      num: +o.num || 0, archive: arch ? Math.max(1, days) : 0 };
  }
  if (kind === 'movie') {
    return { id: String(o.stream_id ?? ''), name: o.name || '', logo: o.stream_icon || '', cat: String(o.category_id ?? ''),
      ext: o.container_extension || 'mp4', added: +o.added || 0, rating: rating(o.rating),
      year: year(o.year || o.release_date || (String(o.name).match(/[(\[]((19|20)\d{2})[)\]]/) || [])[1]) };
  }
  return { id: String(o.series_id ?? ''), name: o.name || '', logo: o.cover || '', cat: String(o.category_id ?? ''),
    added: +o.last_modified || 0, rating: rating(o.rating), year: year(o.releaseDate || o.release_date || o.year),
    genre: o.genre || '', plot: o.plot || '' };
}

function parseM3u(txt) {
  const out = { live: { cats: [], items: [] }, movie: { cats: [], items: [] }, series: { cats: [], items: [] } };
  const catIds = { live: new Map(), movie: new Map(), series: new Map() };
  const lines = txt.split(/\r?\n/);
  let info = null, n = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF')) {
      const attr = (k) => { const m = line.match(new RegExp(k + '="([^"]*)"', 'i')); return m ? m[1] : ''; };
      const comma = line.lastIndexOf(',');
      info = { name: comma >= 0 ? line.slice(comma + 1).trim() : 'Sans nom', logo: attr('tvg-logo'), group: attr('group-title') || 'Autres' };
    } else if (line && !line.startsWith('#') && info) {
      const kind = /\/movie\//i.test(line) ? 'movie' : /\/series\//i.test(line) ? 'series' : 'live';
      const ids = catIds[kind];
      if (!ids.has(info.group)) { ids.set(info.group, String(ids.size + 1)); out[kind].cats.push({ id: String(ids.size), name: info.group }); }
      n++;
      out[kind].items.push({ id: 'm' + n, name: info.name, logo: info.logo, cat: ids.get(info.group), url: line, num: kind === 'live' ? out.live.items.length + 1 : 0 });
      info = null;
    }
  }
  return out;
}

// ---------- favoris et historique ----------
// nom du profil affiché en haut à droite (comme sur la Fire TV)
const Profile = {
  name() { return Store.get('profileName', '') || 'Profil'; },
  setName(n) { Store.set('profileName', String(n || '').trim().slice(0, 30)); },
  initial() { return (this.name().trim()[0] || 'P').toUpperCase(); },
};

// ---------- contrôle parental (comme sur la Fire TV) ----------
// Un code à 4 chiffres protège les catégories adultes. Une fois le code saisi, elles restent ouvertes
// jusqu'au retour à l'accueil.
const Parental = {
  re: /adult|adulte|xxx|porn|\+ ?18|18 ?\+|for adults|erotic|érotique|erotique|playboy|brazzers|hustler|dorcel|redlight/i,
  unlocked: false,
  isAdultName(n) { return !!n && this.re.test(n); },
  get enabled() { return Store.get('parental.on', true); },
  set enabled(v) { Store.set('parental.on', !!v); this.unlocked = false; },
  get hasPin() { return !!Store.get('parental.pin', ''); },
  get locked() { return this.enabled && !this.unlocked; },
  async hash(pin) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mytv-parental:' + pin));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  },
  async check(pin) { return this.hasPin && Store.get('parental.pin', '') === (await this.hash(pin)); },
  async setPin(pin) { Store.set('parental.pin', pin ? await this.hash(pin) : ''); this.unlocked = false; },
  isAdult(kind, it) { return !!(it && Lib[kind] && Lib[kind].adultCats && Lib[kind].adultCats.has(it.cat)); },
  // garde les éléments visibles (les adultes disparaissent tant que c'est verrouillé)
  filter(kind, list) { return this.locked ? list.filter((it) => !this.isAdult(kind, it)) : list; },
  // demande le code (ou le crée la première fois) ; renvoie vrai si c'est ouvert
  async unlock() {
    if (!this.locked) return true;
    if (!this.hasPin) {
      const a = await Dialog.pin('Créer le code parental', 'Choisissez un code à 4 chiffres pour protéger les contenus adultes.');
      if (a === null) return false;
      const b = await Dialog.pin('Confirmer le code', 'Tapez le même code une deuxième fois.');
      if (b === null) return false;
      if (a !== b) { toast('Les deux codes ne sont pas identiques'); return false; }
      await this.setPin(a);
      this.unlocked = true;
      toast('Code parental créé');
      return true;
    }
    for (let i = 0; i < 3; i++) {
      const c = await Dialog.pin('Contenu adulte', i ? 'Code incorrect, réessayez.' : 'Entrez le code parental à 4 chiffres.');
      if (c === null) return false;
      if (await this.check(c)) { this.unlocked = true; return true; }
    }
    toast('Code incorrect');
    return false;
  },
};

// petite fenêtre de saisie / confirmation (les fenêtres du navigateur ne marchent pas dans l'appli)
const Dialog = {
  open({ title, text = '', value = null, placeholder = '', ok = 'OK', cancel = 'Annuler', danger = false }) {
    return new Promise((resolve) => {
      const el = $('#dialog');
      el.innerHTML = `<div class="dlg-box"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
        ${value !== null ? `<input id="dlgIn" value="${esc(value)}" placeholder="${esc(placeholder)}" spellcheck="false">` : ''}
        <div class="row"><button class="btn" data-dlg="0">${esc(cancel)}</button><button class="btn primary" data-dlg="1" ${danger ? 'style="background:#E5484D;color:#fff"' : ''}>${esc(ok)}</button></div></div>`;
      el.hidden = false;
      const input = $('#dlgIn');
      const done = (yes) => { el.hidden = true; el.innerHTML = ''; document.removeEventListener('keydown', key, true); resolve(yes ? (input ? input.value : true) : null); };
      const key = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Enter' && (!document.activeElement || document.activeElement.tagName !== 'BUTTON' || document.activeElement.dataset.dlg === '1')) { e.preventDefault(); e.stopPropagation(); done(true); }
      };
      document.addEventListener('keydown', key, true);
      el.onclick = (e) => { const b = e.target.closest('[data-dlg]'); if (b) done(b.dataset.dlg === '1'); };
      setTimeout(() => (input || el.querySelector('[data-dlg="1"]')).focus(), 30);
      if (input) input.select();
    });
  },
  confirm(title, text, ok = 'Confirmer', danger = true) { return this.open({ title, text, ok, danger }); },
  // code à 4 chiffres masqué (clavier ou pavé numérique), validé tout seul au 4e chiffre
  pin(title, text) {
    return new Promise((resolve) => {
      const el = $('#dialog');
      el.innerHTML = `<div class="dlg-box" style="text-align:center"><h3>${esc(title)}</h3><p>${esc(text || '')}</p>
        <div class="pin">${'<span></span>'.repeat(4)}</div>
        <div class="row" style="justify-content:center"><button class="btn" data-dlg="0">Annuler</button></div></div>`;
      el.hidden = false;
      let v = '';
      const dots = [...el.querySelectorAll('.pin span')];
      const draw = () => dots.forEach((d, i) => d.classList.toggle('on', i < v.length));
      const done = (r) => { el.hidden = true; el.innerHTML = ''; document.removeEventListener('keydown', key, true); resolve(r); };
      const key = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (e.key === 'Escape') return done(null);
        if (e.key === 'Backspace') { v = v.slice(0, -1); draw(); return; }
        if (/^[0-9]$/.test(e.key) && v.length < 4) {
          v += e.key; draw();
          if (v.length === 4) setTimeout(() => done(v), 150);
        }
      };
      document.addEventListener('keydown', key, true);
      el.onclick = (e) => { if (e.target.closest('[data-dlg]')) done(null); };
      draw();
    });
  },
};

const Fav = {
  all() { return Store.get('fav.' + Account.id(), []); },
  key: (kind, id) => `${kind}:${id}`,
  has(kind, id) { return this.all().some((f) => f.key === this.key(kind, id)); },
  toggle(kind, item) {
    const list = this.all();
    const key = this.key(kind, item.id);
    const i = list.findIndex((f) => f.key === key);
    if (i >= 0) list.splice(i, 1);
    else list.unshift({ key, kind, id: item.id, name: item.name, logo: item.logo, num: item.num, ext: item.ext, url: item.url });
    Store.set('fav.' + Account.id(), list);
    return i < 0;
  },
};

const History = {
  all() { return Store.get('hist.' + Account.id(), []); },
  get(key) { return this.all().find((h) => h.key === key); },
  put(entry) {
    const list = this.all().filter((h) => h.key !== entry.key);
    list.unshift({ ...entry, ts: Date.now() });
    Store.set('hist.' + Account.id(), list.slice(0, 300));
  },
  clear(group) {
    const keep = group === 'all' ? [] : this.all().filter((h) => (group === 'live' ? h.kind !== 'live' : group === 'movie' ? h.kind !== 'movie' : h.kind !== 'episode'));
    Store.set('hist.' + Account.id(), keep);
  },
  resumable(h) { return h && h.dur > 0 && h.pos > 30 && h.pos < h.dur * 0.95; },
  lastEpisode(seriesId) { return this.all().find((h) => h.kind === 'episode' && String(h.seriesId) === String(seriesId)); },
};

// ---------- rendu progressif des grandes listes ----------
function renderLazy(container, items, fn, scroller, batch = 120) {
  container.innerHTML = '';
  let i = 0;
  const sentinel = document.createElement('div');
  sentinel.style.cssText = 'height:1px;grid-column:1/-1';
  const more = () => {
    const frag = document.createDocumentFragment();
    const end = Math.min(items.length, i + batch);
    const tmp = document.createElement('div');
    tmp.innerHTML = items.slice(i, end).map(fn).join('');
    while (tmp.firstChild) frag.appendChild(tmp.firstChild);
    i = end;
    container.insertBefore(frag, sentinel);
    if (i >= items.length) { obs.disconnect(); sentinel.remove(); }
  };
  container.appendChild(sentinel);
  const obs = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) more(); }, { root: scroller, rootMargin: '1200px' });
  more();
  if (i < items.length) obs.observe(sentinel);
  container._ensure = (idx) => { while (i <= idx && i < items.length) more(); };
}

// ---------- éléments d'affichage ----------
// image introuvable : on met le nom à la place
window.imgFail = (img, cls) => {
  const d = document.createElement(cls ? 'div' : 'span');
  if (cls) d.className = cls;
  d.textContent = img.dataset.alt || '';
  img.replaceWith(d);
};
function logoBox(it) {
  const letters = esc((it.name || '?').replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, 3).toUpperCase());
  return it.logo
    ? `<div class="logo"><img src="${esc(it.logo)}" loading="lazy" data-alt="${letters}" onerror="imgFail(this,'')"></div>`
    : `<div class="logo">${letters}</div>`;
}
function channelRow(it, kindKey = 'live') {
  const fav = Fav.has('live', it.id);
  return `<button class="ch" data-kind="${kindKey}" data-id="${esc(it.id)}">
    <span class="num">${it.num || ''}</span>${logoBox(it)}
    <span class="nm"><b>${esc(it.name)}</b><small>${esc(App.catName('live', it.cat))}</small></span>
    ${it.archive ? '<span class="tag">REPLAY</span>' : ''}${fav ? `<svg class="star"><use href="#i-star"/></svg>` : ''}
  </button>`;
}
function posterCard(it, kind, extra = {}) {
  const ph = `<div class="ph">${esc(it.name)}</div>`;
  const img = it.logo ? `<img src="${esc(it.logo)}" loading="lazy" data-alt="${esc(it.name)}" onerror="imgFail(this,'ph')">` : ph;
  const sub = [it.year, extra.sub].filter(Boolean).join(' · ');
  return `<button class="poster" data-kind="${kind}" data-id="${esc(it.id)}">
    <div class="img">${img}${it.rating ? `<span class="rate">★ ${esc(it.rating)}</span>` : ''}
      ${Fav.has(kind, it.id) ? `<svg class="fav"><use href="#i-star"/></svg>` : ''}
      ${extra.prog ? `<div class="prog"><div style="width:${extra.prog}%"></div></div>` : ''}</div>
    <div class="t">${esc(it.name)}</div><div class="s">${esc(sub) || '&nbsp;'}</div>
  </button>`;
}

// ---------- application ----------
const App = {
  view: 'home',
  catSel: { live: '*', movie: '*', series: '*' },
  favTab: 'live',
  liveSel: null,
  preview: null,
  searchQ: '',

  catName(kind, id) { const c = Lib[kind].cats.find((x) => x.id === id); return c ? c.name : ''; },

  async start() {
    if (Mac.isMac) document.body.classList.add('mac');
    else $$('[title*="⌘"]').forEach((el) => { el.title = el.title.replace('⌘', 'Ctrl+'); });
    Mac.onMenu((m) => {
      if (m === 'settings') SettingsUi.open();
      if (m === 'search') { if (!$('#player').hidden) return; $('#search').focus(); }
      if (m === 'refresh') this.refresh(true);
    });
    setInterval(() => this.tick(), 10000);
    this.tick();
    this.applyDisplay();
    this.updateProfile();
    if (Account.get()) this.enter();
    else Login.show();
  },

  applyDisplay() {
    const on = Settings.get('showClock');
    $('#clock').hidden = !on;
    $('#pClock').hidden = !on;
  },
  updateProfile() {
    $('#pfAv').textContent = Profile.initial();
    $('#pfName').textContent = Profile.name();
  },
  resetLib() { for (const k of KINDS) Lib.setData(k, { cats: [], items: [] }); Lib.loaded = false; Lib.updated = 0; },
  async switchAccount(a) {
    if (Player.o) await Player.close();
    this.stopPreview();
    Detail.isOpen() && Detail.close();
    SettingsUi.isOpen() && SettingsUi.close();
    Menu.close();
    Store.set('account', a);
    this.resetLib();
    this.liveSel = null;
    this.catSel = { live: '*', movie: '*', series: '*' };
    this.view = 'home';
    toast('Compte : ' + Account.label(a));
    this.enter();
  },
  async logout() {
    const cur = Account.get();
    if (!cur) return Login.show();
    if (!(await Dialog.confirm('Se déconnecter ?', `Le compte « ${Account.label(cur)} » sera retiré de ce Mac.`, 'Se déconnecter'))) return;
    if (Player.o) await Player.close();
    SettingsUi.close(); Menu.close();
    this.stopPreview();
    Account.remove(cur);
    this.resetLib();
    const next = Account.list()[0];
    if (next) this.switchAccount(next);
    else Login.show();
  },
  tick() {
    const t = fmtClock(new Date());
    $('#clock').textContent = t;
    $('#pClock').textContent = t;
  },

  async enter() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    const cached = await Lib.fromCache();
    this.go(this.view);
    if (!cached || Settings.get('refreshOnStart')) this.refresh(!cached);
    else Lib.loaded = true;
  },

  async refresh(loud) {
    if (this._refreshing) return;
    this._refreshing = true;
    const bar = $('#loadbar');
    bar.hidden = false;
    try {
      this.refreshPct = 0;
      await Lib.refresh((label, p) => {
        this.refreshPct = Math.round(p * 100);
        bar.querySelector('span').textContent = `${label} ${this.refreshPct} %`;
        bar.firstElementChild.style.setProperty('--p', this.refreshPct + '%');
        if (SettingsUi.isOpen() && SettingsUi.sec === 'listes') SettingsUi.render();
      });
      if (loud) toast('Listes à jour');
      this.render();
    } catch (e) {
      console.error(e);
      toast(Lib.live.items.length ? 'Serveur injoignable : les listes enregistrées sont affichées' : 'Impossible de charger les listes : ' + (e.message || e), 4500);
    } finally {
      bar.hidden = true;
      this._refreshing = false;
      if (SettingsUi.isOpen()) SettingsUi.render();
    }
  },

  go(view) {
    if (view === 'home') Parental.unlocked = false;
    if (view !== 'search') { this.searchQ = ''; $('#search').value = ''; }
    if (view !== 'live') this.stopPreview();
    this.view = view;
    $$('#tabs .tab').forEach((t) => t.classList.toggle('on', t.dataset.view === view));
    this.render();
  },

  render() {
    const v = $('#view');
    const keepFocus = document.activeElement && v.contains(document.activeElement);
    if (this.view === 'home') HomeView.render(v);
    else if (this.view === 'live') LiveView.render(v);
    else if (this.view === 'movie' || this.view === 'series') GridView.render(v, this.view);
    else if (this.view === 'fav') FavView.render(v);
    else if (this.view === 'search') SearchView.render(v);
    if (keepFocus) document.activeElement.blur();
  },

  stopPreview() {
    if (this.preview) this.preview.stop();
    clearTimeout(this._pvT);
  },

  // ouverture d'un élément quel que soit l'écran
  openItem(kind, id) {
    if (kind === 'live') {
      const it = Lib.find('live', id) || Fav.all().find((f) => f.kind === 'live' && String(f.id) === String(id));
      if (it) this.playLive(it);
    } else if (kind === 'movie' || kind === 'series') {
      const it = Lib.find(kind, id) || Fav.all().find((f) => f.kind === kind && String(f.id) === String(id));
      if (it) Detail.open(kind, it);
    } else if (kind === 'hist') {
      const h = History.get(id);
      if (!h) return;
      if (h.kind === 'live') { const it = Lib.find('live', h.id); if (it) this.playLive(it); }
      else if (h.kind === 'movie') { const it = Lib.find('movie', h.id); Detail.open('movie', it || { id: h.id, name: h.name, logo: h.logo, ext: h.ext }); }
      else if (h.kind === 'episode') {
        const s = Lib.find('series', h.seriesId);
        Detail.open('series', s || { id: h.seriesId, name: h.seriesName, logo: h.logo }, { resume: h });
      }
    }
  },

  liveList() {
    const cat = this.catSel.live;
    const items = cat === '*' ? Parental.filter('live', Lib.live.items) : cat === 'fav' ? Fav.all().filter((f) => f.kind === 'live').map((f) => Lib.find('live', f.id) || f) : (Lib.live.byCat.get(cat) || []);
    return cat === 'fav' ? Parental.filter('live', items) : items;
  },

  async playLive(it, list) {
    this.stopPreview();
    const chans = list || this.liveList();
    await sleep(this.preview ? 300 : 0);
    Player.open({
      kind: 'live', item: it,
      url: it.url || Api.streamUrl('live', it.id),
      list: chans.length ? chans : [it],
    });
  },
};

// ---------- connexion ----------
const Login = {
  type: 'xtream',
  mode: '',
  editing: null,
  // mode : '' (première connexion), 'add' (ajouter un compte), 'edit' (modifier les identifiants)
  show(mode = '', acc = null) {
    this.mode = Account.get() ? mode : '';
    this.editing = acc;
    $('#app').hidden = !!this.mode ? false : true;
    $('#login').hidden = false;
    $('#login').style.zIndex = 80;
    $('#loginError').hidden = true;
    $('#loginCancel').hidden = !this.mode;
    $('#loginSub').textContent = this.mode === 'add' ? 'Ajoutez un autre abonnement IPTV.' : this.mode === 'edit' ? 'Modifiez les identifiants de ce compte.' : 'Entrez les identifiants de votre abonnement IPTV.';
    $('#loginBtn').textContent = this.mode === 'edit' ? 'Enregistrer' : 'Se connecter';
    const a = this.mode === 'edit' ? acc : null;
    $('#fServer').value = a && a.server ? a.server : '';
    $('#fUser').value = a && a.user ? a.user : '';
    $('#fPass').value = a && a.pass ? a.pass : '';
    $('#fM3u').value = a && a.m3u ? a.m3u : '';
    this.setType(a && a.type === 'm3u' ? 'm3u' : 'xtream');
    setTimeout(() => $(this.type === 'm3u' ? '#fM3u' : '#fServer').focus(), 50);
  },
  cancel() { $('#login').hidden = true; this.mode = ''; },
  setType(t) {
    this.type = t;
    $$('#loginTabs .seg-b').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
    $$('#loginForm [data-for]').forEach((d) => { d.hidden = d.dataset.for !== t; });
  },
  async submit() {
    const err = $('#loginError');
    err.hidden = true;
    let acc;
    if (this.type === 'm3u') {
      const link = $('#fM3u').value.trim();
      if (!link) return this.fail('Collez le lien de votre playlist M3U.');
      acc = Account.fromM3u(link) || { type: 'm3u', m3u: link };
    } else {
      const server = Account.normServer($('#fServer').value), user = $('#fUser').value.trim(), pass = $('#fPass').value;
      if (!server || !user || !pass) return this.fail('Remplissez les trois champs.');
      acc = { type: 'xtream', server, user, pass };
    }
    const btn = $('#loginBtn');
    btn.disabled = true;
    btn.textContent = 'Connexion…';
    const prev = Account.get();
    if (this.editing && this.editing.name) acc.name = this.editing.name;
    try {
      if (acc.type === 'xtream') {
        Store.set('account', acc); // essai avec ces identifiants
        const j = await Api.json(Api.url(), { tries: 2, timeout: 20000 });
        const ui = j && j.user_info;
        if (!ui || String(ui.auth) === '0') throw new Error('Identifiants refusés par le serveur.');
        if (ui.status && !/active/i.test(ui.status)) throw new Error(`Abonnement « ${ui.status} ».`);
        Store.set('userinfo.' + Account.id(acc), ui);
      } else {
        const txt = await Api.fetchText(acc.m3u, { tries: 1, timeout: 60000 });
        if (!/#EXTM3U|#EXTINF/.test(txt)) throw new Error("Ce lien ne renvoie pas une playlist M3U.");
      }
      if (this.mode === 'edit' && this.editing) Account.replace(this.editing, acc);
      else Account.set(acc);
      const wasMode = this.mode;
      this.mode = '';
      $('#loginCancel').hidden = true;
      if (wasMode) { $('#login').hidden = true; App.switchAccount(acc); }
      else { App.view = 'home'; App.enter(); }
    } catch (e) {
      if (prev) Store.set('account', prev); else Account.clear();
      this.fail(e.status ? `Le serveur a répondu « ${e.status} ». Vérifiez l'adresse et les identifiants.`
        : e.name === 'AbortError' || e.message === 'Failed to fetch' ? "Serveur injoignable. Vérifiez l'adresse (avec le port, par exemple :8080)." : (e.message || String(e)));
    } finally {
      btn.disabled = false;
      btn.textContent = this.mode === 'edit' ? 'Enregistrer' : 'Se connecter';
    }
  },
  fail(msg) { const e = $('#loginError'); e.textContent = msg; e.hidden = false; },
};

// ---------- Accueil ----------
const HomeView = {
  render(v) {
    const hist = History.all();
    const adultHist = (h) => Parental.locked && (h.kind === 'live' ? Parental.isAdult('live', Lib.find('live', h.id)) : h.kind === 'movie' ? Parental.isAdult('movie', Lib.find('movie', h.id)) : Parental.isAdult('series', Lib.find('series', h.seriesId)));
    const resume = hist.filter((h) => h.kind !== 'live' && History.resumable(h) && !adultHist(h)).slice(0, 20);
    const recentLive = Parental.filter('live', hist.filter((h) => h.kind === 'live').slice(0, 15).map((h) => Lib.find('live', h.id)).filter(Boolean));
    const favs = Fav.all().filter((f) => !(Parental.locked && Parental.isAdult(f.kind, Lib.find(f.kind, f.id)))).slice(0, 30);
    const newest = (k) => Parental.filter(k, [...Lib[k].items]).sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 30);
    const movies = newest('movie'), series = newest('series');
    const hero = resume[0] ? null : movies.find((m) => m.logo);

    const shelf = (title, html) => html ? `<section class="shelf"><h3>${title}</h3><div class="shelf-row">${html}</div></section>` : '';
    const favShelf = favHtmlFn(favs);
    const resumeHtml = resume.map((h) => {
      const pct = Math.round((h.pos / h.dur) * 100);
      const sub = h.kind === 'episode' ? `${h.seriesName || ''} · S${h.season || '?'} É${h.epNum || '?'}` : `Reste ${fmtTime(h.dur - h.pos)}`;
      return `<button class="wide-card" data-kind="hist" data-id="${esc(h.key)}">
        <div class="img cover">${h.image || h.logo ? `<img src="${esc(h.image || h.logo)}" loading="lazy">` : ''}<div class="prog"><div style="width:${pct}%"></div></div></div>
        <div class="t">${esc(h.kind === 'episode' ? h.name : h.name)}</div><div class="s">${esc(sub)}</div></button>`;
    }).join('');
    const liveHtml = recentLive.map((it) => `<button class="wide-card" data-kind="live" data-id="${esc(it.id)}">
        <div class="img">${it.logo ? `<img src="${esc(it.logo)}" loading="lazy">` : `<b>${esc(it.name)}</b>`}</div>
        <div class="t">${esc(it.name)}</div><div class="s">${it.num ? 'Chaîne ' + it.num : 'Direct'}</div></button>`).join('');
    const favHtml = favs.map((f) => f.kind === 'live'
      ? `<button class="wide-card" data-kind="live" data-id="${esc(f.id)}"><div class="img">${f.logo ? `<img src="${esc(f.logo)}" loading="lazy">` : `<b>${esc(f.name)}</b>`}</div><div class="t">${esc(f.name)}</div><div class="s">Direct</div></button>`
      : posterCard(Lib.find(f.kind, f.id) || f, f.kind)).join('');

    const empty = !Lib.live.items.length && !Lib.movie.items.length;
    v.innerHTML = `<div class="home">
      ${resume[0] ? this.heroResume(resume[0]) : hero ? this.heroMovie(hero) : ''}
      ${empty ? `<div class="empty">${App._refreshing ? 'Chargement de vos listes…' : 'Aucune liste chargée. Réglages › Listes › Actualiser.'}</div>` : ''}
      ${favShelf}
      ${shelf('Reprendre', resumeHtml)}
      ${shelf('Chaînes regardées récemment', liveHtml)}
      ${shelf('Films ajoutés récemment', movies.map((m) => posterCard(m, 'movie')).join(''))}
      ${shelf('Séries ajoutées récemment', series.map((s) => posterCard(s, 'series')).join(''))}
    </div>`;
    if (hero) this.loadBackdrop(hero);
  },
  heroResume(h) {
    return `<div class="hero" style="background-image:url('${esc(h.image || h.logo || '')}')"><div class="hero-in">
      <div class="kicker">Reprendre</div><h1>${esc(h.kind === 'episode' ? h.seriesName || h.name : h.name)}</h1>
      <p>${h.kind === 'episode' ? esc(`Saison ${h.season} · Épisode ${h.epNum} — ${h.name}`) : `Il reste ${fmtTime(h.dur - h.pos)}`}</p>
      <div class="row"><button class="btn primary" data-act="resume" data-id="${esc(h.key)}">${icon('i-play')} Reprendre</button></div></div></div>`;
  },
  heroMovie(m) {
    return `<div class="hero" id="hero" style="background-image:url('${esc(m.logo)}')"><div class="hero-in">
      <div class="kicker">Nouveau film</div><h1>${esc(m.name)}</h1><p id="heroPlot">${esc([m.year, m.rating ? '★ ' + m.rating : ''].filter(Boolean).join(' · '))}</p>
      <div class="row"><button class="btn primary" data-kind="movie" data-id="${esc(m.id)}">${icon('i-play')} Voir la fiche</button></div></div></div>`;
  },
  async loadBackdrop(m) {
    if (Account.get().type !== 'xtream') return;
    const key = 'heroinfo.' + m.id;
    let info = Store.get(key, null);
    if (!info) {
      try {
        const j = await Api.call('get_vod_info', `&vod_id=${encodeURIComponent(m.id)}`);
        const i = j.info || {};
        info = { bd: [].concat(i.backdrop_path || [])[0] || '', plot: i.plot || i.description || '' };
        Store.set(key, info);
      } catch { return; }
    }
    const hero = $('#hero');
    if (!hero) return;
    if (info.bd) hero.style.backgroundImage = `url('${info.bd}')`;
    if (info.plot) $('#heroPlot').textContent = info.plot;
  },
};

function favHtmlFn(favs) {
  const head = `<h3 style="display:flex;align-items:center;gap:8px"><svg style="color:var(--gold);width:20px;height:20px"><use href="#i-star"/></svg>Mes favoris${favs.length ? `<button class="btn small" data-goto="fav" style="margin-left:8px">Tout voir</button>` : ''}</h3>`;
  if (!favs.length) return `<section class="shelf">${head}<div class="hint-row">Ajoutez vos chaînes, films et séries préférés avec l'étoile ★ : ils apparaîtront ici.</div></section>`;
  const html = favs.map((f) => f.kind === 'live'
    ? `<button class="wide-card" data-kind="live" data-id="${esc(f.id)}"><div class="img">${f.logo ? `<img src="${esc(f.logo)}" loading="lazy">` : `<b>${esc(f.name)}</b>`}</div><div class="t">${esc(f.name)}</div><div class="s">Direct</div></button>`
    : posterCard(Lib.find(f.kind, f.id) || f, f.kind)).join('');
  return `<section class="shelf">${head}<div class="shelf-row">${html}</div></section>`;
}

// ---------- menu du profil (en haut à droite) ----------
const Menu = {
  isOpen() { return !$('#menu').hidden; },
  close() { $('#menu').hidden = true; },
  toggle() { this.isOpen() ? this.close() : this.open(); },
  open() {
    const cur = Account.get();
    const accs = Account.list();
    $('#menu').innerHTML = `<div class="mh"><span class="av">${esc(Profile.initial())}</span><div><b>${esc(Profile.name())}</b><small>${cur ? esc(Account.label(cur)) : ''}</small></div></div>
      <button class="mi" data-m="rename">Modifier le nom</button>
      <div class="ml">Comptes</div>
      ${accs.map((a, i) => `<button class="mi${cur && Account.id(a) === Account.id(cur) ? ' cur' : ''}" data-m="use" data-i="${i}"><span class="dot"></span><span style="min-width:0">${esc(Account.label(a))}<small>${a.type === 'm3u' ? 'Lien M3U' : esc(a.server)}</small></span></button>`).join('')}
      <button class="mi" data-m="add">＋ Ajouter un compte</button>
      <hr><button class="mi" data-m="account">Réglages du compte</button>
      <button class="mi danger" data-m="logout">Se déconnecter</button>`;
    $('#menu').hidden = false;
    if (document.body.classList.contains('kb')) $('#menu .mi').focus();
  },
  async action(m, i) {
    this.close();
    if (m === 'rename') {
      const n = await Dialog.open({ title: 'Nom du profil', text: 'Ce nom s\'affiche en haut à droite.', value: Profile.name() === 'Profil' ? '' : Profile.name(), placeholder: 'Votre prénom', ok: 'Enregistrer' });
      if (n !== null) { Profile.setName(n); App.updateProfile(); toast('Nom enregistré'); }
    } else if (m === 'use') {
      const a = Account.list()[+i];
      if (a && Account.id(a) !== Account.id(Account.get())) App.switchAccount(a);
    } else if (m === 'add') Login.show('add');
    else if (m === 'account') SettingsUi.open('compte');
    else if (m === 'logout') App.logout();
  },
};

// ---------- catégories (colonne de gauche) ----------
function catColumn(kind, sel, extra = []) {
  const counts = Lib[kind].byCat || new Map();
  const cats = Lib[kind].cats.filter((c) => counts.has(c.id));
  // éléments sans catégorie connue
  const known = new Set(cats.map((c) => c.id));
  for (const id of counts.keys()) if (!known.has(id)) cats.push({ id, name: 'Autres' });
  const adult = Lib[kind].adultCats || new Set();
  const all = [...extra, { id: '*', name: kind === 'live' ? 'Toutes les chaînes' : kind === 'movie' ? 'Tous les films' : 'Toutes les séries', n: Parental.filter(kind, Lib[kind].items).length },
    ...cats.map((c) => ({ ...c, n: counts.get(c.id).length, lock: Parental.locked && adult.has(c.id) }))];
  return all.map((c) => `<button class="cat${c.id === sel ? ' on' : ''}" data-cat="${esc(c.id)}"${c.lock ? ' data-lock="1"' : ''}><span>${c.lock ? '🔒 ' : ''}${esc(c.name)}</span>${c.n != null && !c.lock ? `<small>${c.n}</small>` : ''}</button>`).join('');
}

// ---------- Direct ----------
const LiveView = {
  render(v) {
    const sel = App.catSel.live;
    const nFav = Fav.all().filter((f) => f.kind === 'live').length;
    v.innerHTML = `<div class="cols">
      <div class="cats" id="cats">${catColumn('live', sel, nFav ? [{ id: 'fav', name: '★ Favoris', n: nFav }] : [])}</div>
      <div class="main" id="mainScroll"><div class="main-head"><h2 id="catTitle"></h2><span class="count" id="catCount"></span></div><div class="chlist" id="chlist"></div></div>
      <div class="preview" id="pv">
        <div class="pv-video" id="pvBox" title="Double-clic : plein écran"><video id="pvVideo" muted playsinline></video><div class="spinner" id="pvSpin" hidden></div><span class="pv-hint">Entrée ou double-clic : plein écran</span></div>
        <div class="pv-info" id="pvInfo"><div class="empty" style="padding:20px 0">Choisissez une chaîne pour l'aperçu.</div></div>
      </div></div>`;
    const list = App.liveList();
    $('#catTitle').textContent = sel === '*' ? 'Toutes les chaînes' : sel === 'fav' ? 'Favoris' : App.catName('live', sel) || 'Autres';
    $('#catCount').textContent = `${list.length} chaîne${list.length > 1 ? 's' : ''}`;
    if (!list.length) $('#chlist').innerHTML = `<div class="empty">${App._refreshing ? 'Chargement des chaînes…' : 'Aucune chaîne ici.'}</div>`;
    else renderLazy($('#chlist'), list, (it) => channelRow(it), $('#mainScroll'));
    if (!App.preview || App.preview.video !== $('#pvVideo')) {
      if (App.preview) App.preview.stop();
      App.preview = new Engine($('#pvVideo'));
    }
    if (App.liveSel) {
      const i = list.findIndex((x) => String(x.id) === String(App.liveSel.id));
      if (i >= 0) { $('#chlist')._ensure && $('#chlist')._ensure(i); this.select(App.liveSel, false); }
    }
  },

  select(it, startPreview = true) {
    App.liveSel = it;
    $$('#chlist .ch.on').forEach((e) => e.classList.remove('on'));
    const row = $(`#chlist .ch[data-id="${CSS.escape(String(it.id))}"]`);
    if (row) row.classList.add('on');
    this.info(it, []);
    if (startPreview) {
      clearTimeout(App._pvT);
      App.stopPreview();
      $('#pvBox').style.backgroundImage = it.logo ? `url('${it.logo}')` : '';
      App._pvT = setTimeout(() => this.startPreview(it), 650);
    }
    clearTimeout(this._epgT);
    this._epgT = setTimeout(async () => {
      const epg = await Api.shortEpg(it.id);
      if (App.liveSel === it && App.view === 'live') this.info(it, epg);
    }, 350);
  },

  startPreview(it) {
    const spin = $('#pvSpin');
    if (!spin) return;
    spin.hidden = false;
    $('#pvBox').style.backgroundImage = '';
    App.preview.play(it.url || Api.streamUrl('live', it.id), {
      live: true, preview: true, preferTs: Settings.get('liveFormat') === 'ts',
      onState: (s) => { const sp = $('#pvSpin'); if (sp) sp.hidden = s === 'playing' || s === 'failed'; if (s === 'failed' && $('#pvBox')) $('#pvBox').style.backgroundImage = it.logo ? `url('${it.logo}')` : ''; },
    });
  },

  info(it, epg) {
    const box = $('#pvInfo');
    if (!box) return;
    const now = epg[0], next = epg[1];
    const t = Date.now() / 1000;
    const pct = now ? Math.min(100, Math.max(0, ((t - now.start) / (now.end - now.start)) * 100)) : 0;
    const hm = (s) => fmtClock(new Date(s * 1000));
    const fav = Fav.has('live', it.id);
    box.innerHTML = `<div class="pv-num">${it.num ? 'Chaîne ' + it.num : ''}${it.archive ? ' · Replay ' + it.archive + ' j' : ''}</div><h3>${esc(it.name)}</h3>
      ${now ? `<div class="pv-now"><div class="lbl">EN CE MOMENT</div><b>${esc(now.title)}</b><small>${hm(now.start)} – ${hm(now.end)}</small>
        <div class="epgbar"><div style="width:${pct}%"></div></div>${now.desc ? `<div class="pv-desc">${esc(now.desc)}</div>` : ''}</div>` : `<div class="pv-now"><small>Pas de programme disponible.</small></div>`}
      ${next ? `<div class="pv-next"><div class="lbl">ENSUITE</div><b>${esc(next.title)}</b><small>${hm(next.start)} – ${hm(next.end)}</small></div>` : ''}
      <div class="pv-actions" style="margin-top:16px"><button class="btn primary small" data-act="watch">${icon('i-play')} Regarder</button>
      <button class="btn small${fav ? ' fav-on' : ''}" data-act="favlive">${icon(fav ? 'i-star' : 'i-star-o')} ${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}</button></div>`;
    if (fav) box.querySelector('[data-act=favlive] svg').style.color = 'var(--gold)';
  },

  jumpToNumber(n) {
    const it = Parental.filter('live', Lib.live.items).find((x) => x.num === n);
    if (!it) { toast(`Pas de chaîne ${n}`); return; }
    if (App.catSel.live !== '*' && !(Lib.live.byCat.get(App.catSel.live) || []).includes(it)) App.catSel.live = '*';
    App.liveSel = it;
    this.render($('#view'));
    this.select(it);
    const row = $(`#chlist .ch[data-id="${CSS.escape(String(it.id))}"]`);
    if (row) Nav.focus(row);
  },
};

// ---------- Films / Séries ----------
const GridView = {
  render(v, kind) {
    const sel = App.catSel[kind];
    v.innerHTML = `<div class="cols"><div class="cats" id="cats">${catColumn(kind, sel)}</div>
      <div class="main" id="mainScroll"><div class="main-head"><h2 id="catTitle"></h2><span class="count" id="catCount"></span></div><div class="grid" id="grid"></div></div></div>`;
    let items = sel === '*' ? Parental.filter(kind, [...Lib[kind].items]).sort((a, b) => (b.added || 0) - (a.added || 0)) : (Lib[kind].byCat.get(sel) || []);
    $('#catTitle').textContent = sel === '*' ? (kind === 'movie' ? 'Tous les films' : 'Toutes les séries') : App.catName(kind, sel) || 'Autres';
    $('#catCount').textContent = `${items.length} ${kind === 'movie' ? 'film' : 'série'}${items.length > 1 ? 's' : ''}`;
    if (!items.length) $('#grid').innerHTML = `<div class="empty" style="grid-column:1/-1">${App._refreshing ? 'Chargement…' : 'Rien ici.'}</div>`;
    else {
      const hist = new Map(History.all().filter((h) => h.kind === 'movie').map((h) => [String(h.id), h]));
      renderLazy($('#grid'), items, (it) => {
        const h = kind === 'movie' ? hist.get(String(it.id)) : null;
        return posterCard(it, kind, { prog: History.resumable(h) ? Math.round((h.pos / h.dur) * 100) : 0 });
      }, $('#mainScroll'), 90);
    }
  },
};

// ---------- Favoris ----------
const FavView = {
  render(v) {
    const favs = Fav.all();
    const tab = App.favTab;
    const n = (k) => favs.filter((f) => f.kind === k).length;
    const list = favs.filter((f) => f.kind === tab && !(Parental.locked && Parental.isAdult(f.kind, Lib.find(f.kind, f.id))));
    v.innerHTML = `<div class="main" id="mainScroll" style="height:100%">
      <div class="main-head"><h2>Mes favoris</h2></div>
      <div class="seg-tabs">${KINDS.map((k) => `<button class="cat${k === tab ? ' on' : ''}" data-favtab="${k}"><span>${KIND_LABEL[k]}</span><small>${n(k)}</small></button>`).join('')}</div>
      ${!list.length ? `<div class="empty">Aucun favori ici. Ajoutez-en avec l'étoile ★ sur une chaîne, un film ou une série.</div>`
        : tab === 'live' ? `<div class="chlist" style="max-width:820px">${list.map((f) => channelRow(Lib.find('live', f.id) || f, 'live')).join('')}</div>`
        : `<div class="grid">${list.map((f) => posterCard(Lib.find(tab, f.id) || f, tab)).join('')}</div>`}
    </div>`;
  },
};

// ---------- Recherche ----------
const SearchView = {
  render(v) {
    const q = norm(App.searchQ).trim();
    const words = q.split(/\s+/).filter(Boolean);
    const match = (it) => words.every((w) => it._n.includes(w));
    const res = {};
    for (const k of KINDS) res[k] = Parental.filter(k, Lib[k].items.filter(match)).slice(0, 80);
    const total = KINDS.reduce((s, k) => s + res[k].length, 0);
    v.innerHTML = `<div class="main" id="mainScroll" style="height:100%">
      <div class="main-head"><h2>Résultats pour « ${esc(App.searchQ)} »</h2><span class="count">${total ? '' : 'Aucun résultat'}</span></div>
      ${res.live.length ? `<section class="shelf" style="margin-top:0"><h3 style="padding:0">Chaînes (${res.live.length})</h3><div class="chlist" style="max-width:820px;margin-top:10px">${res.live.slice(0, 20).map((it) => channelRow(it)).join('')}</div></section>` : ''}
      ${res.movie.length ? `<section class="shelf"><h3 style="padding:0">Films (${res.movie.length})</h3><div class="grid" style="margin-top:12px">${res.movie.map((it) => posterCard(it, 'movie')).join('')}</div></section>` : ''}
      ${res.series.length ? `<section class="shelf"><h3 style="padding:0">Séries (${res.series.length})</h3><div class="grid" style="margin-top:12px">${res.series.map((it) => posterCard(it, 'series')).join('')}</div></section>` : ''}
    </div>`;
  },
};

// ---------- fiche film / série ----------
const Detail = {
  kind: null, item: null, data: null, season: null,
  isOpen() { return !$('#detail').hidden; },

  async open(kind, item, opts = {}) {
    if (!item) return;
    this.kind = kind; this.item = item; this.data = null; this.opts = opts;
    const el = $('#detail');
    el.hidden = false;
    el.scrollTop = 0;
    this.render();
    const acc = Account.get();
    if (acc.type !== 'xtream' || item.url) return;
    try {
      if (kind === 'movie') {
        const j = await Api.call('get_vod_info', `&vod_id=${encodeURIComponent(item.id)}`);
        const i = j.info || {};
        const md = j.movie_data || {};
        this.data = {
          title: i.name || item.name, poster: i.movie_image || i.cover_big || item.logo,
          backdrop: [].concat(i.backdrop_path || [])[0] || '', plot: i.plot || i.description || '',
          year: (String(i.releasedate || i.release_date || i.year || '').match(/(19|20)\d{2}/) || [item.year])[0] || '',
          duration: i.duration_secs ? fmtTime(+i.duration_secs).replace(/^(\d+):(\d\d):\d\d$/, '$1 h $2') : (i.duration || ''),
          genre: i.genre || '', rating: item.rating || (parseFloat(i.rating) > 0 ? (+i.rating).toFixed(1) : ''),
          director: i.director || '', cast: i.cast || i.actors || '', trailer: this.yt(i.youtube_trailer || i.trailer),
          ext: md.container_extension || item.ext,
        };
      } else {
        const j = await Api.call('get_series_info', `&series_id=${encodeURIComponent(item.id)}`);
        const i = j.info || {};
        let raw = [];
        if (Array.isArray(j.episodes)) raw = j.episodes.map((arr, k) => [String(k + 1), arr]);
        else if (j.episodes && typeof j.episodes === 'object') raw = Object.entries(j.episodes);
        raw.sort((a, b) => (+a[0] || 0) - (+b[0] || 0));
        const seasons = raw.map(([s, arr]) => ({
          num: s,
          eps: (arr || []).map((o) => {
            const ei = o.info || {};
            return { id: String(o.id), num: o.episode_num, season: s, title: o.title || `Épisode ${o.episode_num}`, ext: o.container_extension || 'mp4',
              image: ei.movie_image || '', plot: ei.plot || '', dur: ei.duration_secs ? +ei.duration_secs : 0, durTxt: ei.duration || '' };
          }),
        })).filter((s) => s.eps.length);
        this.data = {
          title: i.name || item.name, poster: i.cover || item.logo, backdrop: [].concat(i.backdrop_path || [])[0] || '',
          plot: i.plot || '', year: (String(i.releaseDate || i.release_date || '').match(/(19|20)\d{2}/) || [item.year])[0] || '',
          genre: i.genre || '', rating: item.rating || '', director: i.director || '', cast: i.cast || '',
          trailer: this.yt(i.youtube_trailer), seasons,
        };
        const last = History.lastEpisode(item.id);
        this.season = (opts.resume && opts.resume.season) || (last && last.season) || (seasons[0] && seasons[0].num);
      }
      if (this.item === item && this.isOpen()) this.render();
    } catch (e) {
      console.error(e);
      if (this.item === item) { this.data = { error: true }; this.render(); }
    }
  },

  yt(s) {
    s = String(s || '').trim();
    if (!s) return '';
    const m = s.match(/(?:v=|youtu\.be\/|embed\/)([\w-]{11})/);
    return m ? m[1] : (/^[\w-]{11}$/.test(s) ? s : '');
  },

  close() {
    $('#detail').hidden = true;
    $('#detail').innerHTML = '';
    this.item = null;
    App.render();
  },

  render() {
    const it = this.item, d = this.data || {}, kind = this.kind;
    const el = $('#detail');
    const fav = Fav.has(kind, it.id);
    const title = d.title || it.name;
    const poster = d.poster || it.logo;
    const meta = [d.year || it.year, d.duration, d.genre, (d.rating || it.rating) ? `<span class="r">★ ${esc(d.rating || it.rating)}</span>` : '']
      .filter(Boolean).map((x) => (String(x).startsWith('<span') ? x : esc(x)));
    let actions = '';
    if (kind === 'movie') {
      const h = History.get('movie:' + it.id);
      actions = History.resumable(h)
        ? `<button class="btn primary" data-act="play" data-start="${Math.floor(h.pos)}">${icon('i-play')} Reprendre à ${fmtTime(h.pos)}</button><button class="btn" data-act="play" data-start="0">Depuis le début</button>`
        : `<button class="btn primary" data-act="play" data-start="0">${icon('i-play')} Lire</button>`;
    } else if (d.seasons && d.seasons.length) {
      const last = (this.opts && this.opts.resume) || History.lastEpisode(it.id);
      if (last) actions = `<button class="btn primary" data-act="resume-ep">${icon('i-play')} ${History.resumable(last) ? 'Reprendre' : 'Continuer'} S${esc(last.season)} É${esc(last.epNum)}</button>`;
      else actions = `<button class="btn primary" data-act="first-ep">${icon('i-play')} Regarder l'épisode 1</button>`;
    } else if (it.url) {
      actions = `<button class="btn primary" data-act="play" data-start="0">${icon('i-play')} Lire</button>`;
    }
    actions += `<button class="btn${fav ? ' fav-on' : ''}" data-act="fav">${icon(fav ? 'i-star' : 'i-star-o')} ${fav ? 'Dans mes favoris' : 'Ajouter aux favoris'}</button>`;
    if (d.trailer) actions += `<button class="btn" data-act="trailer">${icon('i-yt')} Bande-annonce</button>`;

    let body = '';
    const similar = (Lib[kind].byCat && Lib[kind].byCat.get(it.cat) || []).filter((x) => String(x.id) !== String(it.id)).slice(0, 24);
    const more = similar.length ? `<section class="shelf" style="margin:26px -50px 0"><h3 style="padding:0 50px">Dans la même catégorie</h3><div class="shelf-row" style="padding:6px 50px 16px">${similar.map((x) => posterCard(x, kind)).join('')}</div></section>` : '';
    if (!this.data && Account.get().type === 'xtream' && !it.url) body = `<div class="loading-line">Chargement de la fiche…</div>`;
    else if (d.error) body = `<div class="loading-line">Impossible de charger la fiche. <button class="btn small" data-act="reload">Réessayer</button></div>`;
    else if (d.seasons) {
      const s = d.seasons.find((x) => x.num === this.season) || d.seasons[0];
      body = `${d.seasons.length > 1 ? `<div class="seasons">${d.seasons.map((x) => `<button class="cat${x === s ? ' on' : ''}" data-season="${esc(x.num)}"><span>Saison ${esc(x.num)}</span><small>${x.eps.length}</small></button>`).join('')}</div>` : `<h3>Saison ${esc(s.num)}</h3>`}
        <div class="eps">${s.eps.map((e) => {
          const h = History.get('episode:' + e.id);
          const pct = History.resumable(h) ? Math.round((h.pos / h.dur) * 100) : h && h.pos >= h.dur * 0.95 ? 100 : 0;
          return `<button class="ep" data-ep="${esc(e.id)}"><div class="ei" style="background-image:url('${esc(e.image || poster || '')}')">${icon('i-play')}${pct ? `<div class="prog"><div style="width:${pct}%"></div></div>` : ''}</div>
            <div class="et"><small>Épisode ${esc(e.num)}${e.dur ? ' · ' + Math.round(e.dur / 60) + ' min' : e.durTxt ? ' · ' + esc(e.durTxt) : ''}</small><b>${esc(e.title)}</b>${e.plot ? `<p>${esc(e.plot)}</p>` : ''}</div></button>`;
        }).join('')}</div>`;
    }

    el.innerHTML = `<button class="iconbtn d-back" data-act="close" title="Retour (Échap)">${icon('i-back')}</button>
      <div class="d-hero" style="background-image:url('${esc(d.backdrop || poster || '')}')"><div class="d-in">
        <div class="d-poster">${poster ? `<img src="${esc(poster)}">` : ''}</div>
        <div class="d-txt"><h1>${esc(title)}</h1><div class="d-meta">${meta.join('<span>·</span>')}</div>
          ${d.plot ? `<p class="d-plot">${esc(d.plot)}</p>` : ''}
          ${d.director ? `<p class="d-people"><b>Réalisation :</b> ${esc(d.director)}</p>` : ''}
          ${d.cast ? `<p class="d-people"><b>Avec :</b> ${esc(d.cast)}</p>` : ''}
          <div class="d-actions">${actions}</div></div></div></div>
      <div class="d-body">${body}${more}</div>`;
    const first = el.querySelector('.d-actions .btn');
    if (first && document.body.classList.contains('kb')) first.focus();
  },

  episodes() {
    const d = this.data;
    return d && d.seasons ? d.seasons.flatMap((s) => s.eps) : [];
  },

  playEpisode(epId, startAt) {
    const eps = this.episodes();
    const i = eps.findIndex((e) => e.id === String(epId));
    if (i < 0) return;
    const e = eps[i];
    const series = this.item, d = this.data;
    let start = startAt;
    if (start == null) { const h = History.get('episode:' + e.id); start = History.resumable(h) ? h.pos : 0; }
    Player.open({
      kind: 'episode', item: e, url: Api.streamUrl('series', e.id, e.ext), startAt: start,
      title: series.name, sub: `Saison ${e.season} · Épisode ${e.num} — ${e.title}`,
      series: { id: series.id, name: d.title || series.name, logo: d.poster || series.logo },
      next: eps[i + 1] ? () => this.playEpisode(eps[i + 1].id, 0) : null,
    });
  },

  async action(act, btn) {
    const it = this.item, d = this.data || {};
    if (act === 'close') this.close();
    else if (act === 'reload') this.open(this.kind, it, this.opts);
    else if (act === 'fav') { const on = Fav.toggle(this.kind, { ...it, ext: d.ext || it.ext }); toast(on ? 'Ajouté aux favoris' : 'Retiré des favoris'); this.render(); }
    else if (act === 'trailer') Mac.openExternal(`https://www.youtube.com/watch?v=${d.trailer}`);
    else if (act === 'play') {
      const start = +btn.dataset.start || 0;
      if (this.kind === 'movie') {
        Player.open({ kind: 'movie', item: { ...it, ext: d.ext || it.ext }, url: it.url || Api.streamUrl('movie', it.id, d.ext || it.ext), startAt: start, title: d.title || it.name, sub: [d.year || it.year, d.genre].filter(Boolean).join(' · '), image: d.backdrop || d.poster || it.logo });
      } else Player.open({ kind: 'movie', item: it, url: it.url, startAt: 0, title: it.name });
    } else if (act === 'first-ep') { const eps = this.episodes(); if (eps[0]) this.playEpisode(eps[0].id, 0); }
    else if (act === 'resume-ep') {
      const last = (this.opts && this.opts.resume) || History.lastEpisode(it.id);
      if (!last) return;
      if (History.resumable(last) || !this.episodes().length) { this.playEpisode(last.id); return; }
      const eps = this.episodes();
      const i = eps.findIndex((e) => e.id === String(last.id));
      this.playEpisode((eps[i + 1] || eps[i] || eps[0]).id);
    }
  },
};

// ---------- réglages (rubriques à gauche) ----------
const SettingsUi = {
  sec: 'lecture',
  isOpen() { return !$('#settings').hidden; },
  open(sec) { if (sec) this.sec = sec; $('#settings').hidden = false; this.render(); },
  close() { $('#settings').hidden = true; $('#settings').innerHTML = ''; },
  sections: [
    ['affichage', 'Affichage', 'Heure et débit à l\'écran.'],
    ['lecture', 'Lecture', 'Format du direct, épisodes à la suite.'],
    ['listes', 'Listes', 'Chaînes, films et séries de votre abonnement.'],
    ['parental', 'Contrôle parental', 'Code à 4 chiffres pour les contenus adultes.'],
    ['historique', 'Historique', 'Ce que vous avez regardé.'],
    ['compte', 'Compte', 'Votre abonnement IPTV.'],
    ['touches', 'Raccourcis', 'Clavier, pavé numérique et souris.'],
  ],
  render() {
    const el = $('#settings');
    const s = this.sections.find((x) => x[0] === this.sec);
    const choice = (key, opts) => `<div class="choice">${opts.map(([v, l]) => `<button data-set="${key}" data-val="${esc(JSON.stringify(v))}" class="${Settings.get(key) === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    let body = '';
    if (this.sec === 'affichage') {
      body = `<div class="st-row"><div class="l"><b>Afficher l'heure</b><small>En haut de l'écran et pendant la lecture.</small></div>${choice('showClock', [[true, 'Oui'], [false, 'Non']])}</div>
        <div class="st-row"><div class="l"><b>Afficher le débit</b><small>Pendant le direct : barres de signal et débit en Mb/s, en haut à droite.</small></div>${choice('showBitrate', [[true, 'Oui'], [false, 'Non']])}</div>`;
    } else if (this.sec === 'lecture') {
      body = `<div class="st-row"><div class="l"><b>Format des chaînes en direct</b><small>Si une chaîne reste noire, l'autre format est essayé tout seul.</small></div>${choice('liveFormat', [['hls', 'HLS d\'abord'], ['ts', 'TS d\'abord']])}</div>
        ${window.mac && window.mac.vlc ? `<div class="st-row"><div class="l"><b>Lecteur VLC</b><small>Automatique : tout se lit dans My TV ; en cas de problème, le lecteur de secours intégré prend le relais dans la même fenêtre (il lit les mêmes formats que VLC). La fenêtre VLC ne s'ouvre qu'en tout dernier recours. Toujours : films et séries dans VLC. Jamais : jamais de fenêtre VLC.</small></div>${choice('vodPlayer', [['auto', 'Automatique'], ['vlc', 'Toujours'], ['mytv', 'Jamais']])}</div>` : ''}
        <div class="st-row"><div class="l"><b>Épisode suivant automatique</b><small>À la fin d'un épisode, le suivant démarre.</small></div>${choice('autoNext', [[true, 'Oui'], [false, 'Non']])}</div>`;
    } else if (this.sec === 'listes') {
      const up = Lib.updated ? new Date(Lib.updated).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'jamais';
      body = `<button class="st-row" data-sact="refresh"><div class="l"><b>Actualiser maintenant</b><small>Dernière mise à jour : ${esc(up)}</small></div><span class="v">${App._refreshing ? `En cours… ${App.refreshPct || 0} %` : '↻'}</span></button>
        ${App._refreshing ? `<div class="epgbar" style="margin:-2px 6px 12px"><div style="width:${App.refreshPct || 0}%;background:var(--accent)"></div></div>` : ''}
        <div class="st-row"><div class="l"><b>Actualiser au démarrage</b><small>Les listes enregistrées s'affichent tout de suite, puis se mettent à jour.</small></div>${choice('refreshOnStart', [[true, 'Oui'], [false, 'Non']])}</div>
        <div class="st-row"><div class="l"><b>Contenu</b><small>${Lib.live.items.length} chaînes · ${Lib.movie.items.length} films · ${Lib.series.items.length} séries</small></div></div>`;
    } else if (this.sec === 'parental') {
      const n = KINDS.reduce((t, k) => t + ((Lib[k].adultCats && Lib[k].adultCats.size) || 0), 0);
      body = `<div class="st-row"><div class="l"><b>Protéger les contenus adultes</b><small>${Parental.enabled ? 'Activé : le code est demandé pour ouvrir les catégories adultes.' : 'Désactivé : accès libre, aucun code demandé.'}</small></div>
          <div class="choice"><button data-sact="par-on" class="${Parental.enabled ? 'on' : ''}">Activé</button><button data-sact="par-off" class="${Parental.enabled ? '' : 'on'}">Désactivé</button></div></div>
        <button class="st-row" data-sact="par-pin"><div class="l"><b>${Parental.hasPin ? 'Changer le code' : 'Créer le code'}</b><small>${Parental.hasPin ? "L'ancien code est demandé avant le nouveau." : 'Sinon, il sera créé au premier accès à une catégorie adulte.'}</small></div><span class="v">›</span></button>
        <div class="st-row"><div class="l"><b>Catégories protégées</b><small>${n} catégorie(s) adultes repérées par leur nom (adulte, XXX, +18…). Elles sont aussi masquées dans « Tous », la recherche et l'accueil tant que le code n'est pas saisi. Le verrou revient au retour à l'accueil.</small></div></div>`;
    } else if (this.sec === 'historique') {
      const h = History.all();
      const n = (k) => h.filter((x) => x.kind === k).length;
      body = `<button class="st-row" data-sact="hist-live"><div class="l"><b>Effacer l'historique du Direct</b><small>${n('live')} chaîne(s)</small></div></button>
        <button class="st-row" data-sact="hist-movie"><div class="l"><b>Effacer l'historique des Films</b><small>${n('movie')} film(s)</small></div></button>
        <button class="st-row" data-sact="hist-series"><div class="l"><b>Effacer l'historique des Séries</b><small>${n('episode')} épisode(s)</small></div></button>
        <button class="st-row danger" data-sact="hist-all"><div class="l"><b>Tout effacer</b><small>Les positions de reprise sont aussi effacées.</small></div></button>`;
    } else if (this.sec === 'compte') {
      const a = Account.get();
      const ui = Store.get('userinfo.' + Account.id(), null);
      const exp = ui && +ui.exp_date ? new Date(+ui.exp_date * 1000).toLocaleDateString('fr-FR', { dateStyle: 'long' }) : 'illimitée ou inconnue';
      body = a.type === 'xtream'
        ? `<div class="st-row"><div class="l"><b>Serveur</b><small>${esc(a.server)}</small></div></div>
           <div class="st-row"><div class="l"><b>Utilisateur</b><small>${esc(a.user)}</small></div></div>
           <div class="st-row"><div class="l"><b>Expiration</b><small>${esc(exp)}</small></div></div>
           ${ui && ui.max_connections ? `<div class="st-row"><div class="l"><b>Connexions simultanées</b><small>${esc(ui.active_cons || 0)} / ${esc(ui.max_connections)}</small></div></div>` : ''}`
        : `<div class="st-row"><div class="l"><b>Playlist M3U</b><small style="word-break:break-all">${esc(a.m3u)}</small></div></div>`;
      body = `<div class="st-row"><div class="l"><b>Nom du profil</b><small>Affiché en haut à droite.</small></div><span class="v">${esc(Profile.name())}</span><button class="btn small" data-sact="rename">Modifier</button></div>` + body;
      body += `<button class="st-row" data-sact="edit"><div class="l"><b>Modifier les identifiants</b><small>Adresse du serveur, nom d'utilisateur, mot de passe.</small></div><span class="v">›</span></button>`;
      const accs = Account.list();
      body += `<h3 style="margin:22px 0 10px;font-size:16px">Comptes enregistrés (${accs.length})</h3>`;
      body += accs.map((x, i) => {
        const cur = Account.id(x) === Account.id(a);
        return `<div class="st-row"><div class="l"><b>${esc(Account.label(x))}${cur ? ' <span style="color:#4ADE80;font-size:12px">● actif</span>' : ''}</b><small>${x.type === 'm3u' ? 'Lien M3U' : esc(x.server)}</small></div>
          ${cur ? '' : `<button class="btn small" data-sact="use-${i}">Utiliser</button>`}<button class="btn small" data-sact="label-${i}">Renommer</button>${cur ? '' : `<button class="btn small" data-sact="del-${i}">Supprimer</button>`}</div>`;
      }).join('');
      body += `<button class="st-row" data-sact="add"><div class="l"><b>＋ Ajouter un compte</b><small>Un deuxième abonnement IPTV ; on passe de l'un à l'autre en haut à droite.</small></div></button>`;
      body += `<button class="st-row danger" data-sact="logout"><div class="l"><b>Se déconnecter</b><small>Retire ce compte de ce Mac (ses favoris et son historique restent enregistrés).</small></div></button>`;
    } else if (this.sec === 'touches') {
      const C = Mac.isMac ? '⌘' : 'Ctrl';
      const k = (...ks) => ks.map((x) => `<kbd>${x === '⌘' ? C : x}</kbd>`).join('');
      body = `<div class="keys">
        <h4>Partout</h4>
        <div>${k('←', '↑', '→', '↓')}</div><span>Se déplacer (comme une télécommande)</span>
        <div>${k('Entrée')}</div><span>Ouvrir / lancer</span>
        <div>${k('Échap')}</div><span>Retour</span>
        <div>${k('⌘', 'F')} ${k('/')}</div><span>Rechercher</span>
        <div>${k('⌘', ',')}</div><span>Réglages</span>
        <div>${k('0–9')}</div><span>Direct : aller à la chaîne n° (pavé numérique aussi)</span>
        <h4>Pendant la lecture</h4>
        <div>${k('Espace')} ${k('K')}</div><span>Lecture / pause</span>
        <div>${k('←')} ${k('→')}</div><span>Reculer / avancer de 10 s (Maj : 1 min)</span>
        <div>${k('↑')} ${k('↓')}</div><span>Volume (films, séries) · chaîne précédente / suivante (direct)</span>
        <div>${k('+')} ${k('−')}</div><span>Volume</span>
        <div>${k('M')}</div><span>Couper le son</span>
        <div>${k('F')}</div><span>Plein écran</span>
        <div>${k('N')}</div><span>Épisode suivant</span>
        <div>${k('0–9')}</div><span>Direct : taper un numéro de chaîne</span>
        <h4>Souris</h4>
        <div>Clic</div><span>Choisir · second clic sur une chaîne : plein écran</span>
        <div>Double-clic</div><span>Plein écran (lecteur, aperçu du direct)</span>
        <div>Molette</div><span>Faire défiler · volume dans le lecteur</span>
      </div>`;
    }
    el.innerHTML = `<div class="st-box"><div class="st-head"><h2>Réglages</h2><button class="iconbtn" data-sact="close" title="Fermer (Échap)">${icon('i-close')}</button></div>
      <div class="st-cols"><div class="st-cats">${this.sections.map(([id, l]) => `<button class="cat${id === this.sec ? ' on' : ''}" data-sec="${id}"><span>${l}</span></button>`).join('')}</div>
      <div class="st-main"><h3>${s[1]}</h3><p class="desc">${s[2]}</p>${body}</div></div></div>`;
  },
  async action(a) {
    if (a === 'close') this.close();
    else if (a === 'rename') { await Menu.action('rename'); this.render(); }
    else if (a === 'par-on') { if (!Parental.enabled) { Parental.enabled = true; toast('Protection activée'); App.render(); } this.render(); }
    else if (a === 'par-off') {
      if (!Parental.enabled) return;
      if (Parental.hasPin) {
        const c = await Dialog.pin('Désactiver la protection', 'Entrez le code parental.');
        if (c === null) return;
        if (!(await Parental.check(c))) { toast('Code incorrect'); return; }
      }
      Parental.enabled = false; toast('Protection désactivée'); App.render(); this.render();
    } else if (a === 'par-pin') {
      if (Parental.hasPin) {
        const old = await Dialog.pin('Changer le code', "Entrez d'abord l'ancien code.");
        if (old === null) return;
        if (!(await Parental.check(old))) { toast('Ancien code incorrect'); return; }
      }
      const n1 = await Dialog.pin('Nouveau code', 'Choisissez un code à 4 chiffres.');
      if (n1 === null) return;
      const n2 = await Dialog.pin('Confirmer le code', 'Tapez le même code une deuxième fois.');
      if (n2 === null) return;
      if (n1 !== n2) { toast('Les deux codes ne sont pas identiques'); return; }
      await Parental.setPin(n1);
      toast('Code parental enregistré');
      App.render(); this.render();
    }
    else if (a === 'edit') { this.close(); Login.show('edit', Account.get()); }
    else if (a === 'add') { this.close(); Login.show('add'); }
    else if (a.startsWith('use-')) { const x = Account.list()[+a.slice(4)]; if (x) App.switchAccount(x); }
    else if (a.startsWith('label-')) {
      const l = Account.list(); const x = l[+a.slice(6)];
      if (!x) return;
      const n = await Dialog.open({ title: 'Nom du compte', text: 'Pour reconnaître ce compte dans la liste.', value: x.name || '', placeholder: Account.label({ ...x, name: '' }), ok: 'Enregistrer' });
      if (n === null) return;
      const isCur = Account.id(x) === Account.id(Account.get());
      x.name = n.trim();
      Store.set('accounts', l);
      if (isCur) Store.set('account', x);
      this.render();
    } else if (a.startsWith('del-')) {
      const x = Account.list()[+a.slice(4)];
      if (x && (await Dialog.confirm('Supprimer ce compte ?', Account.label(x), 'Supprimer'))) { Account.remove(x); this.render(); }
    }
    else if (a === 'refresh') { App.refresh(true); setTimeout(() => this.render(), 50); }
    else if (a.startsWith('hist-')) {
      const g = a.slice(5);
      if (!(await Dialog.confirm(g === 'all' ? 'Effacer tout l\'historique ?' : 'Effacer cet historique ?', 'Les positions de reprise concernées sont aussi effacées.', 'Effacer'))) return;
      History.clear(g === 'series' ? 'episode' : g);
      toast('Historique effacé');
      this.render();
      App.render();
    } else if (a === 'logout') App.logout();
  },
};

// ---------- événements ----------
document.addEventListener('click', (e) => {
  const t = e.target.closest('button, [data-nav]');
  if (!t) return;
  // connexion
  if (t.matches('#loginTabs .seg-b')) return Login.setType(t.dataset.type);
  if (t.closest('#menu')) { if (t.dataset.m) Menu.action(t.dataset.m, t.dataset.i); return; }
  if (!t.matches('#btnProfile')) Menu.close();
  if (t.matches('#btnProfile')) return Menu.toggle();
  if (t.matches('#loginCancel')) return Login.cancel();
  if (t.matches('#btnHome')) { Detail.isOpen() && Detail.close(); SettingsUi.isOpen() && SettingsUi.close(); return App.go('home'); }
  if (t.dataset.goto) return App.go(t.dataset.goto);
  if (t.matches('#btnSettings')) return SettingsUi.open();
  if (t.matches('.tab')) return App.go(t.dataset.view);

  // réglages
  if (t.closest('#settings')) {
    if (t.dataset.sec) { SettingsUi.sec = t.dataset.sec; SettingsUi.render(); return; }
    if (t.dataset.set) { Settings.set(t.dataset.set, JSON.parse(t.dataset.val)); SettingsUi.render(); App.applyDisplay(); return; }
    if (t.dataset.sact) return SettingsUi.action(t.dataset.sact);
    return;
  }
  // fiche
  if (t.closest('#detail')) {
    if (t.dataset.act) return Detail.action(t.dataset.act, t);
    if (t.dataset.season) { Detail.season = t.dataset.season; Detail.render(); return; }
    if (t.dataset.ep) return Detail.playEpisode(t.dataset.ep);
    if (t.classList.contains('poster') && t.dataset.kind) { App.openItem(t.dataset.kind, t.dataset.id); return; }
    return;
  }
  if (!t.closest('#view')) return;

  if (t.dataset.cat) {
    if (t.dataset.lock) {
      Parental.unlock().then((ok) => { if (ok) { App.catSel[App.view] = t.dataset.cat; App.render(); $('#mainScroll') && ($('#mainScroll').scrollTop = 0); } });
      return;
    }
    App.catSel[App.view] = t.dataset.cat;
    const kb = document.body.classList.contains('kb');
    App.render();
    $('#mainScroll') && ($('#mainScroll').scrollTop = 0);
    if (kb) Nav.focus($('#cats .cat.on'));
    return;
  }
  if (t.dataset.favtab) { App.favTab = t.dataset.favtab; App.render(); Nav.focus($(`[data-favtab="${App.favTab}"]`)); return; }
  if (t.dataset.act === 'resume') return App.openItem('hist', t.dataset.id);
  if (t.dataset.act === 'watch' && App.liveSel) return App.playLive(App.liveSel);
  if (t.dataset.act === 'favlive' && App.liveSel) {
    const on = Fav.toggle('live', App.liveSel);
    toast(on ? 'Ajouté aux favoris' : 'Retiré des favoris');
    const row = $(`#chlist .ch[data-id="${CSS.escape(String(App.liveSel.id))}"]`);
    if (row) row.outerHTML = channelRow(App.liveSel);
    LiveView.select(App.liveSel, false);
    return;
  }
  if (t.classList.contains('ch') && App.view === 'live') {
    const it = Lib.find('live', t.dataset.id) || App.liveList().find((x) => String(x.id) === t.dataset.id);
    if (!it) return;
    if (App.liveSel && String(App.liveSel.id) === String(it.id) && e.detail !== 0) return App.playLive(it);
    return LiveView.select(it);
  }
  if (t.dataset.kind) {
    if (t.dataset.kind === 'live' && App.view === 'fav') {
      const list = Fav.all().filter((f) => f.kind === 'live').map((f) => Lib.find('live', f.id) || f);
      const it = list.find((x) => String(x.id) === t.dataset.id);
      if (it) App.playLive(it, list);
      return;
    }
    App.openItem(t.dataset.kind, t.dataset.id);
  }
});

document.addEventListener('dblclick', (e) => {
  if (e.target.closest('#pvBox') && App.liveSel) App.playLive(App.liveSel);
});

// survol au clavier d'une chaîne : aperçu après une courte pause
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (App.view === 'live' && t.classList && t.classList.contains('ch') && document.body.classList.contains('kb')) {
    clearTimeout(App._focusT);
    App._focusT = setTimeout(() => {
      if (document.activeElement !== t) return;
      const it = Lib.find('live', t.dataset.id) || App.liveList().find((x) => String(x.id) === t.dataset.id);
      if (it && (!App.liveSel || String(App.liveSel.id) !== String(it.id))) LiveView.select(it);
    }, 450);
  }
});

$('#loginForm').addEventListener('submit', (e) => { e.preventDefault(); Login.submit(); });

let searchT = null;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchT);
  const q = e.target.value;
  searchT = setTimeout(() => {
    if (q.trim().length >= 2) {
      if (App.view !== 'search') { App._before = App.view; App.stopPreview(); }
      App.searchQ = q;
      App.view = 'search';
      $$('#tabs .tab').forEach((t) => t.classList.remove('on'));
      App.render();
    } else if (App.view === 'search') App.go(App._before || 'home');
  }, 220);
});

// numéro de chaîne tapé au clavier ou au pavé numérique
const NumEntry = {
  buf: '', t: null,
  push(d, onDone) {
    this.buf = (this.buf + d).slice(-4);
    clearTimeout(this.t);
    toast(`Chaîne ${this.buf}…`, 1300);
    this.t = setTimeout(() => { const n = +this.buf; this.buf = ''; if (n) onDone(n); }, 1100);
  },
};

document.addEventListener('keydown', (e) => {
  if (!$('#player').hidden) return; // le lecteur gère ses touches
  if (!$('#dialog').hidden) return;
  if (!$('#login').hidden) { if (e.key === 'Escape' && Login.mode) Login.cancel(); return; }
  const inInput = document.activeElement && document.activeElement.tagName === 'INPUT';

  if (e.key === 'Escape' || (e.key === 'Backspace' && !inInput)) {
    if (Menu.isOpen()) { Menu.close(); e.preventDefault(); return; }
    if (SettingsUi.isOpen()) { SettingsUi.close(); e.preventDefault(); return; }
    if (Detail.isOpen()) { Detail.close(); e.preventDefault(); return; }
    if (inInput && document.activeElement.id === 'search') {
      const s = $('#search'); s.value = ''; s.blur();
      if (App.view === 'search') App.go(App._before || 'home');
      e.preventDefault();
      return;
    }
    return;
  }
  if (e.key === '/' && !inInput) { e.preventDefault(); $('#search').focus(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); SettingsUi.open(); return; }
  if (inInput && e.key === 'Enter' && document.activeElement.id === 'search') {
    const first = $('#view .ch, #view .poster');
    if (first) { document.body.classList.add('kb'); Nav.focus(first); }
    e.preventDefault();
    return;
  }

  // Entrée sur une chaîne du Direct : plein écran directement
  if (e.key === 'Enter' && document.activeElement && document.activeElement.classList.contains('ch') && App.view === 'live') {
    const id = document.activeElement.dataset.id;
    const it = Lib.find('live', id) || App.liveList().find((x) => String(x.id) === id);
    if (it) { e.preventDefault(); App.liveSel = it; App.playLive(it); }
    return;
  }

  if (!inInput && /^[0-9]$/.test(e.key) && App.view === 'live' && !Detail.isOpen() && !SettingsUi.isOpen()) {
    NumEntry.push(e.key, (n) => LiveView.jumpToNumber(n));
    e.preventDefault();
    return;
  }
  if (Nav.handle(e)) e.preventDefault();
});

window.addEventListener('DOMContentLoaded', () => App.start());
