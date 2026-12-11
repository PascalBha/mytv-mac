// Moteur de lecture : HLS (.m3u8) avec hls.js, MPEG-TS (.ts) avec mpegts.js, lecture directe,
// et en dernier recours ffmpeg (fourni avec l'appli) qui convertit le son AC3 / DTS en AAC.
// Si une vidéo démarre sans son, on passe tout seul par ffmpeg, à la même position.
'use strict';
class Engine {
  constructor(video) {
    this.video = video;
    this.hls = null;
    this.ts = null;
    this.token = 0;
    this.watch = null;
    this.audioT = null;
    this.cands = [];
    this.idx = 0;
    this.opts = {};
    this.mode = '';
    this.offset = 0;
    this.ffDur = 0;
    this.ffInfo = null;
    video.addEventListener('playing', () => {
      this._clearWatch();
      this._state('playing');
      this._audioCheck();
    });
    video.addEventListener('waiting', () => this._state('waiting'));
    video.addEventListener('error', () => {
      const c = this.cands[this.idx];
      if (c && (c.type === 'native' || c.type.startsWith('ffmpeg')) && this.video.getAttribute('src')) this._next(c.type, video.error);
    });
  }

  static get canFfmpeg() { return !!(window.mac && window.mac.transcode); }

  static candidates(url, live, preferTs, preview) {
    const u = url.split('?')[0].toLowerCase();
    const ext = (u.match(/\.([a-z0-9]{2,4})$/) || [])[1] || '';
    const ff = Engine.canFfmpeg && !preview ? [{ type: 'ffmpeg', url }, { type: 'ffmpeg-enc', url }] : [];
    if (live && (ext === 'ts' || ext === 'm3u8')) {
      const q = url.includes('?') ? url.slice(url.indexOf('?')) : '';
      const b = url.split('?')[0].replace(/\.(ts|m3u8)$/i, '');
      const hls = { type: 'hls', url: b + '.m3u8' + q }, ts = { type: 'ts', url: b + '.ts' + q };
      const ffc = ff.length ? [{ type: 'ffmpeg', url: b + '.ts' + q }, { type: 'ffmpeg-enc', url: b + '.ts' + q }] : [];
      if (ext === 'm3u8') return [hls, ts, ...ffc];
      return preferTs ? [ts, hls, ...ffc] : [hls, ts, ...ffc];
    }
    if (live) return [{ type: 'native', url }, { type: 'ts', url }, ...ff];
    if (ext === 'm3u8') return [{ type: 'hls', url }, ...ff];
    if (ext === 'ts') return [{ type: 'ts', url }, ...ff, { type: 'native', url }];
    // .mkv, .avi… : le moteur du Mac les lit mal (son AC3/DTS) → ffmpeg d'abord
    if (['mkv', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'vob', 'divx', 'xvid', 'mts', 'm2ts', 'ogm', 'rmvb'].includes(ext)) return [...ff, { type: 'native', url }];
    return [{ type: 'native', url }, ...ff];
  }

  play(url, opts = {}) {
    this.stop();
    this.opts = opts;
    this.url = url;
    this.cands = Engine.candidates(url, !!opts.live, !!opts.preferTs, !!opts.preview);
    // VLC en secours : dès qu'un problème est détecté, on passe à VLC (au lieu des conversions ffmpeg)
    if (opts.vlcFallback && !opts.preview) {
      this.cands = this.cands.filter((c) => !c.type.startsWith('ffmpeg'));
      this.cands.push({ type: 'vlc', url });
    }
    this.idx = 0;
    this.ffInfo = null;
    this.lastError = '';
    this._start();
  }

  retry() { if (this.url) this.play(this.url, { ...this.opts, startAt: this.time || this.opts.startAt }); }

  stop() {
    this.token++;
    this._clearWatch();
    this._teardownOnly();
    if (window.mac && window.mac.transcode && this.mode === 'ffmpeg') window.mac.transcode.stop();
    this.mode = '';
  }

  get current() { return this.cands[this.idx]; }

  // ---- temps (en mode ffmpeg, la vidéo repart de 0 à chaque saut : on ajoute le décalage) ----
  get time() { return this.mode === 'ffmpeg' ? this.offset + (this.video.currentTime || 0) : (this.video.currentTime || 0); }
  get duration() {
    if (this.mode === 'ffmpeg') return this.ffDur > 0 ? this.ffDur : NaN;
    return this.video.duration;
  }
  get bufferedEnd() {
    const v = this.video;
    let b = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 1) b = Math.max(b, v.buffered.end(i));
    return (this.mode === 'ffmpeg' ? this.offset : 0) + b;
  }
  get seekable() { return !this.opts.live && isFinite(this.duration) && this.duration > 0; }
  seek(t) {
    if (!this.seekable) return;
    t = Math.max(0, Math.min(this.duration - 1, t));
    if (this.mode === 'ffmpeg') this._ffStart(t, this.token);
    else this.video.currentTime = t;
  }

  _state(s, info) { if (this.opts.onState) this.opts.onState(s, info); }
  _clearWatch() {
    if (this.watch) { clearTimeout(this.watch); this.watch = null; }
    if (this.audioT) { clearTimeout(this.audioT); this.audioT = null; }
  }

  // image mais pas de son (AC3, DTS…) : on bascule sur ffmpeg à la même position
  _audioCheck() {
    if (this.opts.preview) return;
    const cur = this.cands[this.idx];
    // conversion du son seulement, mais image non décodée (HEVC 10 bits, Dolby Vision…) : on réencode l'image
    if (cur && cur.type === 'ffmpeg') {
      const tok = this.token;
      if (this.audioT) clearTimeout(this.audioT);
      this.audioT = setTimeout(() => {
        const v = this.video;
        if (tok !== this.token || v.paused) return;
        if (v.webkitVideoDecodedByteCount === 0 && this.ffInfo && this.ffInfo.video) this._next('image non décodée');
      }, 4000);
      return;
    }
    if (this.mode === 'ffmpeg') return;
    const ffIdx = this.cands.findIndex((c, i) => i > this.idx && (c.type === 'ffmpeg' || c.type === 'vlc'));
    if (ffIdx < 0) return;
    const tok = this.token;
    if (this.audioT) clearTimeout(this.audioT);
    this.audioT = setTimeout(() => {
      const v = this.video;
      if (tok !== this.token || v.paused) return;
      const a = v.webkitAudioDecodedByteCount, vid = v.webkitVideoDecodedByteCount;
      if (typeof a === 'number' && a === 0 && vid > 0) {
        console.warn('Pas de son décodé : ' + this.cands[ffIdx].type);
        if (this.cands[ffIdx].type !== 'vlc') this._state('converting');
        const at = this.opts.live ? 0 : v.currentTime;
        this.idx = ffIdx;
        this._teardownOnly();
        this.token++;
        this.opts.startAt = at;
        this._start();
      }
    }, 3500);
  }

  _next(why, detail) {
    const tok = this.token;
    console.warn('Format en échec :', this.cands[this.idx] && this.cands[this.idx].type, why, detail || '');
    if (this.idx + 1 < this.cands.length) {
      const at = !this.opts.live && this.video.currentTime > 1 ? this.time : this.opts.startAt;
      this.idx++;
      this._teardownOnly();
      this.opts.startAt = at;
      // laisser au serveur le temps de fermer la connexion précédente
      setTimeout(() => { if (tok === this.token) this._start(); }, 400);
    } else {
      this._teardownOnly();
      const T = window.mac && window.mac.transcode;
      const fail = () => { if (tok === this.token) this._state('failed', { why, detail, code: detail && detail.code }); };
      if (T && T.lastError && !this.lastError) T.lastError().then((e) => { this.lastError = e; fail(); }, fail);
      else fail();
    }
  }

  _teardownOnly() {
    if (this.watch) { clearTimeout(this.watch); this.watch = null; }
    if (this.audioT) { clearTimeout(this.audioT); this.audioT = null; }
    if (this.hls) { try { this.hls.destroy(); } catch {} this.hls = null; }
    if (this.ts) { try { this.ts.pause(); this.ts.unload(); this.ts.detachMediaElement(); this.ts.destroy(); } catch {} this.ts = null; }
    const v = this.video;
    try { v.pause(); } catch {}
    v.removeAttribute('src');
    try { v.load(); } catch {}
  }

  _start() {
    const c = this.cands[this.idx];
    const v = this.video;
    const tok = ++this.token;
    this.mode = c.type.startsWith('ffmpeg') ? 'ffmpeg' : c.type;
    this.offset = 0;
    this._state('loading', c);
    // le direct doit montrer une image en 12 s, sinon on change de format
    const toVlc = this.opts.vlcFallback;
    const limit = c.type.startsWith('ffmpeg') ? 45000 : this.opts.live ? (toVlc ? 8000 : 12000) : (toVlc ? 12000 : 30000);
    if (c.type === 'vlc') {
      // la suite se passe dans VLC (lecteur extérieur, livré avec l'appli)
      this._clearWatch();
      this.mode = 'vlc';
      this._state('vlc', { url: c.url, at: this.opts.live ? 0 : (this.opts.startAt || 0) });
      return;
    }
    this.watch = setTimeout(() => { if (tok === this.token && v.readyState < 3) this._next('délai dépassé'); }, limit);

    const startAt = this.opts.startAt || 0;
    const go = () => { const p = v.play(); if (p && p.catch) p.catch(() => {}); };

    if (c.type.startsWith('ffmpeg')) {
      this._ffStart(startAt, tok);
    } else if (c.type === 'hls') {
      if (!window.Hls || !Hls.isSupported()) { this._next('hls indisponible'); return; }
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: this.opts.live ? 20 : 60,
        manifestLoadingMaxRetry: 2,
        levelLoadingMaxRetry: 3,
        fragLoadingMaxRetry: 4,
        startPosition: startAt > 0 ? startAt : -1,
      });
      this.hls = hls;
      this._recovered = false;
      hls.on(Hls.Events.MANIFEST_PARSED, () => { if (tok === this.token) go(); });
      hls.on(Hls.Events.ERROR, (_e, d) => {
        if (tok !== this.token || !d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !this._recovered) { this._recovered = true; hls.recoverMediaError(); return; }
        this._next('hls ' + d.details);
      });
      hls.loadSource(c.url);
      hls.attachMedia(v);
    } else if (c.type === 'ts') {
      if (!window.mpegts || !mpegts.isSupported()) { this._next('mpegts indisponible'); return; }
      const p = mpegts.createPlayer(
        { type: 'mpegts', isLive: !!this.opts.live, url: c.url },
        { enableWorker: true, lazyLoad: false, liveBufferLatencyChasing: false, autoCleanupSourceBuffer: true, stashInitialSize: 384 * 1024 });
      this.ts = p;
      p.on(mpegts.Events.ERROR, (type, detail) => { if (tok === this.token) this._next('ts ' + type, detail); });
      p.attachMediaElement(v);
      p.load();
      if (startAt > 0 && !this.opts.live) v.addEventListener('loadedmetadata', () => { v.currentTime = startAt; }, { once: true });
      go();
    } else {
      v.src = c.url;
      if (startAt > 0) v.addEventListener('loadedmetadata', () => { try { v.currentTime = startAt; } catch {} }, { once: true });
      go();
    }
  }

  async _ffStart(at, tok) {
    const T = window.mac && window.mac.transcode;
    const c = this.cands[this.idx];
    if (!T) { this._next('ffmpeg indisponible'); return; }
    const v = this.video;
    this._state('loading', c);
    if (!this.ffInfo || this.ffInfo.url !== c.url) {
      const info = await T.probe(c.url);
      if (tok !== this.token) return;
      if (!info || !info.ok) {
        // le flux ne s'ouvre pas du tout : inutile d'essayer de réencoder
        this.cands = this.cands.filter((x, i) => i <= this.idx || !x.type.startsWith('ffmpeg'));
        this.lastError = info && info.error;
        this._next('ffmpeg', { message: info && info.error, open: true });
        return;
      }
      this.ffInfo = { ...info, url: c.url };
      this.ffDur = info.duration || 0;
    }
    this.mode = 'ffmpeg';
    this.offset = this.opts.live ? 0 : Math.max(0, at || 0);
    const src = await T.url(c.url, this.offset, this.ffInfo, !!this.opts.live, c.type === 'ffmpeg-enc');
    if (tok !== this.token) return;
    try { v.pause(); } catch {}
    v.src = src;
    const p = v.play();
    if (p && p.catch) p.catch(() => {});
  }
}
