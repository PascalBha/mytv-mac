// Lecteur plein fenêtre : clavier (comme Netflix sur ordinateur), souris et pavé numérique.
'use strict';
const Player = {
  el: null, v: null, engine: null, o: null,
  hideT: null, saveT: null, epgT: null, clickT: null, numT: null, numBuf: '',
  enteredFull: false, isFull: false,

  init() {
    this.el = $('#player');
    this.v = $('#video');
    this.engine = new Engine(this.v);
    const v = this.v;

    v.addEventListener('timeupdate', () => this.updateTime());
    v.addEventListener('progress', () => this.updateTime());
    v.addEventListener('durationchange', () => this.updateTime());
    v.addEventListener('play', () => this.updatePlay());
    v.addEventListener('pause', () => { this.updatePlay(); this.showUi(true); this.save(); });
    v.addEventListener('playing', () => {
      $('#pSpinner').hidden = true;
      $('#pError').hidden = true;
      if (this.o && this.o.kind === 'live') History.put({ key: 'live:' + this.o.item.id, kind: 'live', id: this.o.item.id, name: this.o.item.name, logo: this.o.item.logo });
    });
    v.addEventListener('waiting', () => { $('#pSpinner').hidden = false; });
    v.addEventListener('ended', () => this.onEnded());
    v.addEventListener('volumechange', () => this.updateVol());

    // contrôles
    $('#pBack').onclick = () => this.close();
    $('#pErrBack').onclick = () => this.close();
    $('#pPlay').onclick = () => this.toggle();
    $('#pRew').onclick = () => this.seekBy(-10);
    $('#pFwd').onclick = () => this.seekBy(10);
    $('#pMute').onclick = () => { v.muted = !v.muted; };
    $('#pVol').oninput = (e) => { v.volume = +e.target.value; v.muted = v.volume === 0; };
    $('#pFull').onclick = () => this.toggleFull();
    $('#pChUp').onclick = () => this.zap(-1);
    $('#pChDown').onclick = () => this.zap(1);
    $('#pNext').onclick = () => this.o && this.o.next && this.o.next();
    $('#pFav').onclick = () => this.toggleFav();
    $('#pRetry').onclick = () => { $('#pError').hidden = true; $('#pSpinner').hidden = false; this.engine.retry(); };
    $('#pVlc').onclick = async () => {
      const ok = await Mac.openVlc(this.o.url);
      if (ok) { toast('Ouvert dans VLC'); this.close(); return; }
      if (await Dialog.confirm("VLC n'est pas installé", "VLC est un lecteur gratuit qui lit tous les formats. Ouvrir la page de téléchargement ? Une fois installé, revenez sur ce film et cliquez à nouveau sur « Ouvrir dans VLC ».", 'Télécharger VLC', false)) {
        Mac.openExternal('https://www.videolan.org/vlc/');
      }
    };

    // souris : clic = pause, double-clic = plein écran, molette = volume
    v.addEventListener('click', () => {
      clearTimeout(this.clickT);
      this.clickT = setTimeout(() => { if (this.o) this.toggle(); }, 230);
    });
    v.addEventListener('dblclick', () => { clearTimeout(this.clickT); this.toggleFull(); });
    this.el.addEventListener('wheel', (e) => {
      if (e.target.closest('#pBar')) return;
      e.preventDefault();
      this.volBy(e.deltaY < 0 ? 0.05 : -0.05);
    }, { passive: false });
    this.el.addEventListener('mousemove', () => this.showUi());

    // barre de progression : clic, glisser, aperçu du temps au survol
    const bar = $('#pBar');
    const posAt = (e) => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
    bar.addEventListener('pointerdown', (e) => {
      if (!this.engine.seekable) return;
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('drag');
      this.dragging = true;
      this.dragTo(posAt(e));
    });
    bar.addEventListener('pointermove', (e) => {
      const p = posAt(e);
      const h = $('#pHover');
      const D = this.engine.duration;
      if (isFinite(D)) { h.hidden = false; h.style.left = p * 100 + '%'; h.textContent = fmtTime(p * D); }
      if (this.dragging) this.dragTo(p);
    });
    bar.addEventListener('pointerleave', () => { $('#pHover').hidden = true; });
    const end = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      bar.classList.remove('drag');
      this.engine.seek(posAt(e) * this.engine.duration);
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);

    Mac.onFullscreen((on) => { this.isFull = on; $('#pFull use').setAttribute('href', on ? '#i-exitfull' : '#i-full'); });
    document.addEventListener('keydown', (e) => this.key(e), true);
  },

  open(o) {
    // films et séries : avec VLC (intégré à l'appli) si c'est le réglage choisi
    if (o.kind !== 'live' && Settings.get('vodPlayer') === 'vlc' && this.vlcOk && !o.noVlc) {
      this.openVlc(o);
      return;
    }
    this.openInternal(o);
  },

  async openVlc(o) {
    const ok = await window.mac.vlc.available();
    if (!ok) { this.openInternal(o); return; }
    toast('Lecture dans VLC…', 3000);
    const title = o.kind === 'episode' ? `${o.title || ''} — ${o.sub || ''}` : (o.title || o.item.name);
    const r = await window.mac.vlc.play({ url: o.url, start: o.startAt || 0, title });
    if (!r || !r.ok) { toast("VLC n'a pas pu démarrer : lecture dans My TV"); this.openInternal({ ...o, noVlc: true }); return; }
    this.vlc = { job: r.job, o };
  },
  // position envoyée par VLC toutes les 3 s : même historique que le lecteur intégré
  vlcSave(v, ended) {
    const cur = this.vlc;
    if (!cur || v.job !== cur.job) return;
    const o = cur.o;
    const dur = v.length || 0;
    const pos = ended ? dur : v.time || 0;
    if (!dur || pos < 5) return;
    if (o.kind === 'movie') History.put({ key: 'movie:' + o.item.id, kind: 'movie', id: o.item.id, name: o.title || o.item.name, logo: o.item.logo, image: o.image, ext: o.item.ext, pos, dur });
    else if (o.kind === 'episode') {
      const e = o.item;
      History.put({ key: 'episode:' + e.id, kind: 'episode', id: e.id, name: e.title, logo: o.series.logo, image: e.image || o.series.logo, ext: e.ext,
        seriesId: o.series.id, seriesName: o.series.name, season: e.season, epNum: e.num, pos, dur });
    }
  },
  vlcExit(v) {
    const cur = this.vlc;
    if (!cur || v.job !== cur.job) return;
    const ended = cur.o.kind !== 'live' && v.length > 0 && v.time >= v.length - 20;
    this.vlcSave(v, ended);
    this.vlc = null;
    if (v.error) { toast("VLC n'a pas pu démarrer : lecture dans My TV"); this.openInternal({ ...cur.o, noVlc: true }); return; }
    if (ended && cur.o.next && Settings.get('autoNext')) { toast('Épisode suivant'); cur.o.next(); return; }
    if (Detail.isOpen()) Detail.render(); else App.render();
  },

  // problème détecté dans le lecteur My TV : on ferme et on continue dans VLC, à la même position
  async handOverToVlc(info) {
    const o = this.o;
    if (!o) return;
    this.save();
    clearInterval(this.saveT); clearInterval(this.epgT); clearInterval(this.rateT);
    this.engine.stop();
    this.el.hidden = true;
    this.o = null;
    Mac.keepAwake(false);
    if (this.enteredFull) { this.enteredFull = false; await Mac.fullscreen(false); }
    toast('Problème de lecture : passage à VLC', 3000);
    const at = info && info.at ? info.at : 0;
    const title = o.kind === 'live' ? o.item.name : o.kind === 'episode' ? `${o.title || ''} — ${o.sub || ''}` : (o.title || o.item.name);
    const r = await window.mac.vlc.play({ url: o.url, start: at, title });
    if (!r || !r.ok) { this.openInternal({ ...o, noVlc: true, startAt: at }); return; }
    this.vlc = { job: r.job, o };
  },

  openInternal(o) {
    if (!this.el) this.init();
    this.o = o;
    const v = this.v;
    this.el.hidden = false;
    this.el.classList.toggle('live', o.kind === 'live');
    $('#pError').hidden = true;
    $('#pSpinner').hidden = false;
    $('#pNext').hidden = !o.next;
    $('#pLive').hidden = o.kind !== 'live';
    v.volume = Settings.get('volume');
    v.muted = Settings.get('muted');
    this.updateVol();
    this.setTitles();
    this.updateFav();
    this.engine.play(o.url, {
      live: o.kind === 'live',
      preferTs: Settings.get('liveFormat') === 'ts',
      startAt: o.startAt || 0,
      vlcFallback: this.vlcOk && !o.noVlc && Settings.get('vodPlayer') !== 'mytv',
      onState: (s, info) => this.onState(s, info),
    });
    Mac.keepAwake(true);
    this.showUi();
    clearInterval(this.saveT);
    this.saveT = setInterval(() => this.save(), 5000);
    this.startRate();
    if (o.kind === 'live') this.loadEpg();
    document.activeElement && document.activeElement.blur();
  },

  setTitles() {
    const o = this.o;
    if (o.kind === 'live') {
      $('#pTitle').textContent = `${o.item.num ? o.item.num + '  ·  ' : ''}${o.item.name}`;
      $('#pSub').textContent = App.catName('live', o.item.cat);
    } else {
      $('#pTitle').textContent = o.title || o.item.name;
      $('#pSub').textContent = o.sub || '';
    }
  },

  async close() {
    if (!this.o) return;
    this.save();
    clearInterval(this.saveT);
    clearInterval(this.epgT);
    clearInterval(this.rateT);
    this.engine.stop();
    this.el.hidden = true;
    this.el.classList.remove('hide-ui');
    $('#pNumber').hidden = true;
    const wasLive = this.o.kind === 'live';
    const item = this.o.item;
    this.o = null;
    Mac.keepAwake(false);
    if (this.enteredFull) { this.enteredFull = false; await Mac.fullscreen(false); }
    if (wasLive && App.view === 'live') { App.liveSel = item; App.render(); }
    else if (Detail.isOpen()) Detail.render();
    else App.render();
  },

  // débit réel mesuré sur les données décodées (comme les barres de la Fire TV)
  startRate() {
    clearInterval(this.rateT);
    const box = $('#pRate');
    box.hidden = true;
    if (!this.o || this.o.kind !== 'live' || !Settings.get('showBitrate')) return;
    let last = null, avg = 0;
    this.rateT = setInterval(() => {
      const v = this.v;
      const bytes = (v.webkitVideoDecodedByteCount || 0) + (v.webkitAudioDecodedByteCount || 0);
      if (last !== null && bytes >= last && !v.paused) {
        const mbps = ((bytes - last) * 8) / 1e6;
        avg = avg ? avg * 0.6 + mbps * 0.4 : mbps;
        const bars = avg <= 0.05 ? 0 : avg < 1 ? 1 : avg < 2 ? 2 : avg < 4 ? 3 : avg < 7 ? 4 : 5;
        box.querySelectorAll('.bars i').forEach((el, i) => el.classList.toggle('on', i < bars));
        box.classList.toggle('low', bars <= 1);
        box.classList.toggle('mid', bars === 2);
        $('#pRateV').textContent = avg.toFixed(1).replace('.', ',') + ' Mb/s';
        box.hidden = false;
      }
      last = bytes;
    }, 1000);
  },

  onState(s, info) {
    if (s === 'vlc') { this.handOverToVlc(info); return; }
    if (s === 'loading') $('#pSpinner').hidden = false;
    if (s === 'converting') toast('Format difficile : passage au lecteur de secours intégré…', 3500);
    if (s === 'failed') {
      $('#pSpinner').hidden = true;
      const code = info && info.code;
      let msg;
      if (this.o.kind === 'live') msg = "Cette chaîne ne répond pas pour le moment (les deux formats ont été essayés). Elle est peut-être hors service, ou votre abonnement est déjà utilisé sur un autre appareil.";
      else if (info && info.detail && info.detail.open) msg = "Le serveur n'ouvre pas ce film pour le moment (abonnement déjà utilisé sur un autre appareil, ou fichier retiré). Réessayez dans un instant.";
      else if (code === 4 || code === 3) msg = "Ce fichier vidéo n'est pas lisible ici, même après conversion. Ouvrez-le dans VLC, qui lit tous les formats.";
      else msg = "La vidéo ne se charge pas. Le serveur ne répond pas ou le fichier n'existe plus.";
      $('#pErrorText').textContent = msg;
      const det = (this.engine.lastError || (info && info.detail && info.detail.message) || '').toString();
      $('#pErrorDetail').textContent = det ? 'Détail : ' + det.slice(0, 300) : '';
      $('#pError').hidden = false;
      this.showUi(true);
    }
  },

  // ---- lecture ----
  toggle() {
    if (!this.o) return;
    const v = this.v;
    if (v.paused) { v.play().catch(() => {}); this.flash('i-play'); }
    else { v.pause(); this.flash('i-pause'); }
  },
  updatePlay() { $('#pPlay use').setAttribute('href', this.v.paused ? '#i-play' : '#i-pause'); },

  seekBy(s) {
    if (!this.o || this.o.kind === 'live' || !this.engine.seekable) return;
    // en mode conversion, plusieurs appuis rapides = un seul saut
    this._seekTarget = (this._seekT ? this._seekTarget : this.engine.time) + s;
    clearTimeout(this._seekT);
    const target = this._seekTarget;
    this.dragTo(Math.min(1, Math.max(0, target / this.engine.duration)));
    this._seekT = setTimeout(() => { this._seekT = null; this.engine.seek(target); }, this.engine.mode === 'ffmpeg' ? 450 : 0);
    this.flash(s < 0 ? 'i-rew' : 'i-fwd', `${s > 0 ? '+' : '−'}${Math.abs(s) >= 60 ? Math.abs(s) / 60 + ' min' : Math.abs(s) + ' s'}`);
    this.showUi();
  },
  dragTo(p) {
    $('#pFill').style.width = p * 100 + '%';
    $('#pKnob').style.left = p * 100 + '%';
    $('#pPos').textContent = fmtTime(p * this.engine.duration);
  },

  updateTime() {
    const v = this.v;
    if (!this.o || this.o.kind === 'live' || this.dragging || this._seekT) return;
    const d = this.engine.duration, t = this.engine.time;
    if (!isFinite(d) || d <= 0) { $('#pPos').textContent = fmtTime(t); $('#pRemain').textContent = ''; $('#pEnd').textContent = ''; return; }
    const p = Math.min(1, t / d);
    $('#pFill').style.width = p * 100 + '%';
    $('#pKnob').style.left = p * 100 + '%';
    $('#pBuf').style.width = Math.min(100, (this.engine.bufferedEnd / d) * 100) + '%';
    $('#pPos').textContent = fmtTime(t);
    $('#pRemain').textContent = '-' + fmtTime(d - t);
    $('#pEnd').textContent = 'Fin à ' + fmtClock(new Date(Date.now() + ((d - t) / (v.playbackRate || 1)) * 1000));
    if (this.o.next) $('#pNext').hidden = false;
  },

  onEnded() {
    if (!this.o) return;
    this.save(true);
    if (this.o.next && Settings.get('autoNext')) { toast('Épisode suivant'); this.o.next(); }
    else this.showUi(true);
  },

  // ---- volume ----
  volBy(d) {
    const v = this.v;
    v.muted = false;
    v.volume = Math.min(1, Math.max(0, Math.round((v.volume + d) * 100) / 100));
    this.flash(v.volume === 0 ? 'i-mute' : 'i-vol', Math.round(v.volume * 100) + ' %');
  },
  updateVol() {
    const v = this.v;
    $('#pVol').value = v.muted ? 0 : v.volume;
    $('#pMute use').setAttribute('href', v.muted || v.volume === 0 ? '#i-mute' : '#i-vol');
    Settings.set('volume', v.volume);
    Settings.set('muted', v.muted);
  },

  // ---- plein écran ----
  async toggleFull() {
    const on = !(await Mac.fullscreen());
    if (on) this.enteredFull = true;
    await Mac.fullscreen(on);
    if (!on) this.enteredFull = false;
  },

  // ---- direct : zapping, numéro, guide ----
  zap(step) {
    const o = this.o;
    if (!o || o.kind !== 'live' || !o.list || o.list.length < 2) return;
    let i = o.list.findIndex((x) => String(x.id) === String(o.item.id));
    i = (i + step + o.list.length) % o.list.length;
    this.switchTo(o.list[i]);
  },
  switchTo(it) {
    const o = this.o;
    o.item = it;
    o.url = it.url || Api.streamUrl('live', it.id);
    App.liveSel = it;
    $('#pError').hidden = true;
    $('#pSpinner').hidden = false;
    this.setTitles();
    this.updateFav();
    $('#pEpgNow').textContent = ''; $('#pEpgNext').textContent = ''; $('#pEpgBar').style.width = '0';
    this.engine.play(o.url, { live: true, preferTs: Settings.get('liveFormat') === 'ts', vlcFallback: this.vlcOk && Settings.get('vodPlayer') !== 'mytv', onState: (s, info) => this.onState(s, info) });
    this.showUi();
    this.loadEpg();
    this.startRate();
  },
  numKey(d) {
    this.numBuf = (this.numBuf + d).slice(-4);
    const n = +this.numBuf;
    const it = Parental.filter('live', Lib.live.items).find((x) => x.num === n);
    const box = $('#pNumber');
    box.innerHTML = `${esc(this.numBuf)}<small>${it ? esc(it.name) : '…'}</small>`;
    box.hidden = false;
    clearTimeout(this.numT);
    this.numT = setTimeout(() => this.numCommit(), 1500);
  },
  numCommit() {
    clearTimeout(this.numT);
    $('#pNumber').hidden = true;
    const n = +this.numBuf;
    this.numBuf = '';
    if (!n || !this.o) return;
    const it = Parental.filter('live', Lib.live.items).find((x) => x.num === n);
    if (!it) { toast(`Pas de chaîne ${n}`); return; }
    if (!this.o.list.includes(it)) this.o.list = Parental.filter('live', Lib.live.items);
    this.switchTo(it);
  },
  async loadEpg() {
    clearInterval(this.epgT);
    const draw = async () => {
      if (!this.o || this.o.kind !== 'live') return;
      const it = this.o.item;
      const epg = await Api.shortEpg(it.id);
      if (!this.o || this.o.item !== it) return;
      const now = epg[0], next = epg[1];
      const hm = (s) => fmtClock(new Date(s * 1000));
      const t = Date.now() / 1000;
      $('#pEpgNow').textContent = now ? `${now.title}  ·  ${hm(now.start)} – ${hm(now.end)}` : 'Pas de programme disponible';
      $('#pEpgBar').style.width = now ? Math.min(100, Math.max(0, ((t - now.start) / (now.end - now.start)) * 100)) + '%' : '0';
      $('#pEpgNext').textContent = next ? `Ensuite : ${next.title} (${hm(next.start)})` : '';
    };
    draw();
    this.epgT = setInterval(draw, 60000);
  },

  // ---- favoris ----
  favTarget() {
    const o = this.o;
    if (!o) return null;
    if (o.kind === 'live') return ['live', o.item];
    if (o.kind === 'movie') return ['movie', o.item];
    if (o.kind === 'episode' && o.series) return ['series', o.series];
    return null;
  },
  toggleFav() {
    const t = this.favTarget();
    if (!t) return;
    const on = Fav.toggle(t[0], t[1]);
    toast(on ? 'Ajouté aux favoris' : 'Retiré des favoris');
    this.updateFav();
  },
  updateFav() {
    const t = this.favTarget();
    const on = t && Fav.has(t[0], t[1].id);
    $('#pFav use').setAttribute('href', on ? '#i-star' : '#i-star-o');
    $('#pFav').style.color = on ? 'var(--gold)' : '';
  },

  // ---- reprise ----
  save(ended) {
    const o = this.o, v = this.v;
    if (!o || o.kind === 'live') return;
    const dur = isFinite(this.engine.duration) ? this.engine.duration : 0;
    const pos = ended ? dur : this.engine.time;
    if (!dur || pos < 5) return;
    if (o.kind === 'movie') {
      History.put({ key: 'movie:' + o.item.id, kind: 'movie', id: o.item.id, name: o.title || o.item.name, logo: o.item.logo, image: o.image, ext: o.item.ext, pos, dur });
    } else if (o.kind === 'episode') {
      const e = o.item;
      History.put({ key: 'episode:' + e.id, kind: 'episode', id: e.id, name: e.title, logo: o.series.logo, image: e.image || o.series.logo, ext: e.ext,
        seriesId: o.series.id, seriesName: o.series.name, season: e.season, epNum: e.num, pos, dur });
    }
  },

  // ---- affichage ----
  showUi(stay) {
    this.el.classList.remove('hide-ui');
    clearTimeout(this.hideT);
    if (stay) return;
    this.hideT = setTimeout(() => {
      if (this.o && !this.v.paused && !this.dragging && $('#pError').hidden) this.el.classList.add('hide-ui');
    }, 3000);
  },
  flash(iconId, text) {
    const f = $('#pFlash');
    f.innerHTML = `<svg><use href="#${iconId}"/></svg>${text ? `<span>${esc(text)}</span>` : ''}`;
    f.classList.add('show');
    clearTimeout(this._flashT);
    this._flashT = setTimeout(() => f.classList.remove('show'), 650);
  },

  key(e) {
    if (!this.o || this.el.hidden) return;
    const k = e.key;
    const live = this.o.kind === 'live';
    let used = true;
    if (k === ' ' || k === 'k' || k === 'K' || k === 'MediaPlayPause') this.toggle();
    else if (k === 'Escape' || k === 'Backspace') {
      if (this.isFull) { this.enteredFull = false; Mac.fullscreen(false); } else this.close();
    }
    else if (k === 'ArrowLeft') this.seekBy(e.shiftKey ? -60 : -10);
    else if (k === 'ArrowRight') this.seekBy(e.shiftKey ? 60 : 10);
    else if (k === 'ArrowUp' || k === 'PageUp') { if (live) this.zap(-1); else this.volBy(0.05); }
    else if (k === 'ArrowDown' || k === 'PageDown') { if (live) this.zap(1); else this.volBy(-0.05); }
    else if (k === '+' || k === '=' ) this.volBy(0.05);
    else if (k === '-' || k === '_') this.volBy(-0.05);
    else if (k === 'm' || k === 'M') this.v.muted = !this.v.muted;
    else if (k === 'f' || k === 'F') this.toggleFull();
    else if ((k === 'n' || k === 'N' || k === 'MediaTrackNext') && this.o.next) this.o.next();
    else if (/^[0-9]$/.test(k) && live) this.numKey(k);
    else if (k === 'Enter' && live && this.numBuf) this.numCommit();
    else if (k === 'Enter') this.showUi();
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); this.showUi(); }
  },
};

if (window.mac && window.mac.vlc) {
  window.mac.vlc.available().then((ok) => { Player.vlcOk = !!ok; });
  window.mac.vlc.onProgress((v) => Player.vlcSave(v, false));
  window.mac.vlc.onExit((v) => Player.vlcExit(v));
}
