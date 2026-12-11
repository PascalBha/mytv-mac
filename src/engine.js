// Moteur de lecture : HLS (.m3u8) avec hls.js, MPEG-TS (.ts) avec mpegts.js, le reste en lecture directe.
// Pour le direct, on essaie un format puis l'autre automatiquement (comme sur la Fire TV).
'use strict';
class Engine {
  constructor(video) {
    this.video = video;
    this.hls = null;
    this.ts = null;
    this.token = 0;
    this.watch = null;
    this.cands = [];
    this.idx = 0;
    this.opts = {};
    video.addEventListener('playing', () => { this._clearWatch(); this._state('playing'); });
    video.addEventListener('waiting', () => this._state('waiting'));
    video.addEventListener('error', () => {
      if (this.cands[this.idx] && this.cands[this.idx].type === 'native') this._next('native', video.error);
    });
  }

  static candidates(url, live, preferTs) {
    const u = url.split('?')[0].toLowerCase();
    const isTs = u.endsWith('.ts'), isHls = u.endsWith('.m3u8');
    if (live && (isTs || isHls)) {
      const base = url.replace(/\.(ts|m3u8)(\?|$)/i, '$2');
      const q = url.includes('?') ? url.slice(url.indexOf('?')) : '';
      const b = base.split('?')[0];
      const hls = { type: 'hls', url: b + '.m3u8' + q }, ts = { type: 'ts', url: b + '.ts' + q };
      if (isHls) return [hls, ts];
      return preferTs ? [ts, hls] : [hls, ts];
    }
    if (live) return [{ type: 'native', url }, { type: 'ts', url }];
    if (isHls) return [{ type: 'hls', url }];
    if (isTs) return [{ type: 'ts', url }, { type: 'native', url }];
    return [{ type: 'native', url }];
  }

  play(url, opts = {}) {
    this.stop();
    this.opts = opts;
    this.url = url;
    this.cands = Engine.candidates(url, !!opts.live, !!opts.preferTs);
    this.idx = 0;
    this._start();
  }

  retry() { if (this.url) this.play(this.url, this.opts); }

  stop() {
    this.token++;
    this._clearWatch();
    if (this.hls) { try { this.hls.destroy(); } catch {} this.hls = null; }
    if (this.ts) {
      try { this.ts.pause(); this.ts.unload(); this.ts.detachMediaElement(); this.ts.destroy(); } catch {}
      this.ts = null;
    }
    const v = this.video;
    try { v.pause(); } catch {}
    v.removeAttribute('src');
    try { v.load(); } catch {}
  }

  get current() { return this.cands[this.idx]; }

  _state(s, info) { if (this.opts.onState) this.opts.onState(s, info); }
  _clearWatch() { if (this.watch) { clearTimeout(this.watch); this.watch = null; } }

  _next(why, detail) {
    const tok = this.token;
    console.warn('Format en échec :', this.cands[this.idx] && this.cands[this.idx].type, why, detail || '');
    if (this.idx + 1 < this.cands.length) {
      this.idx++;
      // laisser au serveur le temps de fermer la connexion précédente
      this._teardownOnly();
      setTimeout(() => { if (tok === this.token) this._start(); }, 400);
    } else {
      this._teardownOnly();
      this._state('failed', { why, detail, code: detail && detail.code });
    }
  }

  _teardownOnly() {
    this._clearWatch();
    if (this.hls) { try { this.hls.destroy(); } catch {} this.hls = null; }
    if (this.ts) { try { this.ts.unload(); this.ts.detachMediaElement(); this.ts.destroy(); } catch {} this.ts = null; }
    this.video.removeAttribute('src');
    try { this.video.load(); } catch {}
  }

  _start() {
    const c = this.cands[this.idx];
    const v = this.video;
    const tok = ++this.token;
    this._state('loading', c);
    // le direct doit montrer une image en 12 s, sinon on change de format
    const limit = this.opts.live ? 12000 : 30000;
    this.watch = setTimeout(() => { if (tok === this.token && v.readyState < 3) this._next('délai dépassé'); }, limit);

    const startAt = this.opts.startAt || 0;
    const go = () => { const p = v.play(); if (p && p.catch) p.catch(() => {}); };

    if (c.type === 'hls') {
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
      hls.on(Hls.Events.MANIFEST_PARSED, () => { if (tok === this.token) go(); });
      hls.on(Hls.Events.ERROR, (_e, d) => {
        if (tok !== this.token || !d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !this._recovered) { this._recovered = true; hls.recoverMediaError(); return; }
        this._next('hls ' + d.details);
      });
      this._recovered = false;
      hls.loadSource(c.url);
      hls.attachMedia(v);
    } else if (c.type === 'ts') {
      if (!window.mpegts || !mpegts.isSupported()) { this._next('mpegts indisponible'); return; }
      const p = mpegts.createPlayer(
        { type: 'mpegts', isLive: !!this.opts.live, url: c.url },
        {
          enableWorker: true,
          lazyLoad: false,
          liveBufferLatencyChasing: false,
          autoCleanupSourceBuffer: true,
          stashInitialSize: 384 * 1024,
        });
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
}
