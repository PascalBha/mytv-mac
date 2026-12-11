// My TV pour Mac et Windows — processus principal (fenêtre, menus, accès disque, ouverture dans VLC)
const { app, BrowserWindow, Menu, ipcMain, shell, session, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// Même identité que l'appli Fire TV : certains serveurs IPTV refusent les navigateurs « classiques »
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 MonIPTV/1.0';
app.userAgentFallback = USER_AGENT;

let win = null;
let sleepBlock = null;

function cacheDir() {
  const d = path.join(app.getPath('userData'), 'cache');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const safeKey = (k) => String(k).replace(/[^a-z0-9_.-]/gi, '_').slice(0, 120);

// ---------- VLC intégré (films et séries) ----------
// VLC est livré avec l'appli. On le lance en plein écran et on suit la lecture
// par son interface web locale (position, durée) pour la reprise et l'épisode suivant.
const crypto = require('crypto');
const Vlc = {
  proc: null, port: 0, pass: '', timer: null, last: null, job: 0,
  bin() {
    if (process.env.VLC_PATH) return process.env.VLC_PATH;
    const base = app.isPackaged ? path.join(process.resourcesPath, 'vlc') : path.join(__dirname, 'build', 'vlc', process.platform === 'darwin' ? 'mac' : 'win');
    if (process.platform === 'darwin') return path.join(base, 'VLC.app', 'Contents', 'MacOS', 'VLC');
    if (process.platform === 'win32') return path.join(base, 'vlc.exe');
    return '';
  },
  available() { const b = this.bin(); return !!b && (b === process.env.VLC_PATH || fs.existsSync(b)); },
  freePort() {
    return new Promise((resolve) => {
      const s = require('net').createServer();
      s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
  },
  status() {
    return new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: this.port, path: '/requests/status.json',
        headers: { Authorization: 'Basic ' + Buffer.from(':' + this.pass).toString('base64') }, timeout: 2000 }, (res) => {
        let d = '';
        res.on('data', (c) => { d += c; });
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  },
  stop() {
    clearInterval(this.timer);
    if (this.proc) { try { this.proc.kill(); } catch {} }
    this.proc = null;
  },
  async play({ url, start = 0, title = '' }) {
    if (!this.available()) return { ok: false, error: 'VLC absent' };
    this.stop();
    const job = ++this.job;
    this.port = await this.freePort();
    this.pass = crypto.randomBytes(8).toString('hex');
    const args = [
      '--fullscreen', '--play-and-exit', '--no-video-title-show',
      '--extraintf=http', '--http-host=127.0.0.1', `--http-port=${this.port}`, `--http-password=${this.pass}`,
    ];
    if (start > 1) args.push(`--start-time=${Math.floor(start)}`);
    if (title) args.push(`--meta-title=${title}`);
    if (process.platform === 'win32') args.push('--no-qt-privacy-ask', '--no-qt-updates-notif', '--qt-continue=0');
    args.push(url);
    let p;
    try { p = spawn(this.bin(), args, { stdio: 'ignore', windowsHide: false }); } catch (e) { return { ok: false, error: String(e) }; }
    this.proc = p;
    this.last = { time: start, length: 0 };
    const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };
    p.on('error', (e) => { if (job === this.job) { clearInterval(this.timer); send('vlc:exit', { job, error: String(e), ...this.last }); } });
    p.on('exit', () => {
      if (job !== this.job) return;
      clearInterval(this.timer);
      this.proc = null;
      send('vlc:exit', { job, ...this.last });
      if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
    });
    this.timer = setInterval(async () => {
      const st = await this.status();
      if (!st || job !== this.job) return;
      const time = +st.time || 0, length = +st.length || 0;
      if (length > 0 || time > 0) { this.last = { time, length, state: st.state }; send('vlc:progress', { job, ...this.last }); }
    }, 3000);
    return { ok: true, job };
  },
};

// ---------- conversion du son avec ffmpeg ----------
// Le moteur vidéo du Mac (Chromium) ne lit pas le son AC3 / E-AC3 / DTS ni certains .mkv.
// ffmpeg (fourni avec l'appli) garde l'image telle quelle et convertit le son en AAC, à la volée.
const http = require('http');
const Tc = {
  server: null, port: 0, jobs: new Map(), procs: new Map(), seq: 0,
  bin() {
    if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    if (app.isPackaged) return path.join(process.resourcesPath, 'ffmpeg', exe);
    const os = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
    const local = path.join(__dirname, 'build', 'ffmpeg', `${os}-${process.arch}`, exe);
    return os !== 'linux' && fs.existsSync(local) ? local : 'ffmpeg';
  },
  available() {
    const b = this.bin();
    return b === 'ffmpeg' || fs.existsSync(b);
  },
  inputArgs(url) {
    const a = ['-hide_banner', '-nostdin', '-user_agent', USER_AGENT];
    if (/^https?:/i.test(url)) a.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '4', '-rw_timeout', '20000000');
    return a;
  },
  // l'abonnement peut encore compter la connexion précédente : on réessaie un peu plus tard
  async probe(url) {
    let r;
    for (let i = 0; i < 3; i++) {
      r = await this.probeOnce(url);
      if (r.ok) return r;
      await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
    }
    return r;
  },
  probeOnce(url) {
    return new Promise((resolve) => {
      const args = [...this.inputArgs(url), '-analyzeduration', '4000000', '-probesize', '4000000', '-i', url];
      let err = '';
      let p;
      try { p = spawn(this.bin(), args, { windowsHide: true }); } catch (e) { return resolve({ ok: false, error: String(e) }); }
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 25000);
      p.stderr.on('data', (d) => { err += d; if (err.length > 200000) err = err.slice(-200000); });
      p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: String(e) }); });
      p.on('close', () => {
        clearTimeout(t);
        const dm = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        const duration = dm ? (+dm[1]) * 3600 + (+dm[2]) * 60 + parseFloat(dm[3]) : 0;
        const streams = [];
        const re = /Stream #0:(\d+)(?:\[[^\]]*\])?(?:\(([a-z]{2,3})\))?:\s*(Video|Audio):\s*([a-z0-9_]+)/gi;
        let m;
        while ((m = re.exec(err))) streams.push({ index: +m[1], lang: (m[2] || '').toLowerCase(), type: m[3], codec: m[4].toLowerCase() });
        const video = streams.find((s) => s.type === 'Video' && !/mjpeg|png|bmp/.test(s.codec));
        const audios = streams.filter((s) => s.type === 'Audio');
        const audio = audios.find((s) => ['fre', 'fra', 'fr'].includes(s.lang)) || audios[0];
        if (!video && !audio) return resolve({ ok: false, error: this.lastError = (err.split('\n').filter((l) => /error|invalid|refused|denied|not found|403|404/i.test(l)).pop() || 'flux illisible').trim() });
        resolve({ ok: true, duration, video, audio, audios });
      });
    });
  },
  makeUrl(url, start, info, live, encode) {
    const id = String(++this.seq);
    this.jobs.set(id, { url, start: Math.max(0, +start || 0), info, live, encode: !!encode });
    if (this.jobs.size > 20) this.jobs.delete(this.jobs.keys().next().value);
    return `http://127.0.0.1:${this.port}/tc/${id}`;
  },
  args(job) {
    const { url, start, info, live, encode } = job;
    const a = [...this.inputArgs(url), '-loglevel', 'error'];
    if (start > 0 && !live) a.push('-ss', String(start));
    a.push('-i', url);
    if (info.video) a.push('-map', `0:${info.video.index}`);
    if (info.audio) a.push('-map', `0:${info.audio.index}`);
    if (info.video) {
      const c = info.video.codec;
      if (!encode && c === 'h264') a.push('-c:v', 'copy');
      else if (!encode && (c === 'hevc' || c === 'h265')) a.push('-c:v', 'copy', '-tag:v', 'hvc1');
      else {
        // image réencodée en H.264 (puce vidéo du Mac : rapide et peu gourmand), 1080p maximum
        a.push('-vf', "scale='min(1920,iw)':-2", '-pix_fmt', 'yuv420p');
        if (process.platform === 'darwin') a.push('-c:v', 'h264_videotoolbox', '-b:v', '8M', '-maxrate', '10M', '-allow_sw', '1', '-realtime', '1');
        // Windows : x264 rapide (fonctionne sur tous les PC)
        else a.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21');
      }
    }
    if (info.audio) a.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
    a.push('-sn', '-dn', '-max_muxing_queue_size', '4096',
      '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '2000000', 'pipe:1');
    return a;
  },
  stopAll() {
    for (const p of this.procs.values()) { try { p.kill('SIGKILL'); } catch {} }
    this.procs.clear();
  },
  start() {
    this.server = http.createServer((req, res) => {
      const m = req.url.match(/^\/tc\/(\d+)/);
      const job = m && this.jobs.get(m[1]);
      if (!job) { res.writeHead(404); return res.end(); }
      // un seul flux converti à la fois (les abonnements IPTV limitent les connexions)
      this.stopAll();
      const p = spawn(this.bin(), this.args(job), { windowsHide: true });
      this.procs.set(m[1], p);
      let errTxt = '';
      p.stderr.on('data', (d) => { errTxt = (errTxt + d).slice(-4000); });
      p.on('close', (code) => { this.procs.delete(m[1]); if (code && errTxt) { this.lastError = errTxt.trim().split('\n').slice(-3).join(' '); console.warn('ffmpeg :', errTxt.trim()); } });
      p.on('error', () => { try { res.destroy(); } catch {} });
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      p.stdout.pipe(res);
      const kill = () => { try { p.kill('SIGKILL'); } catch {} };
      req.on('close', kill);
      res.on('close', kill);
    });
    this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; });
  },
};

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 840,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#0D0E10',
    title: 'My TV',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 22 },
    show: false,
    autoHideMenuBar: process.platform !== 'darwin',
    icon: path.join(__dirname, 'src', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // les serveurs IPTV n'envoient pas d'en-têtes CORS : sans ça, ni la liste ni les flux ne se chargent
      webSecurity: false,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  // liens externes (bande-annonce YouTube…) : dans le navigateur du Mac
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('enter-full-screen', () => win.webContents.send('fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('fullscreen', false));
}

function setupNetwork() {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    if (/^https?:/.test(details.url)) {
      h['User-Agent'] = USER_AGENT;
      // une page locale envoie « Origin: null », que certains serveurs refusent
      delete h['Origin'];
      delete h['origin'];
    }
    cb({ requestHeaders: h });
  });
  ses.webRequest.onHeadersReceived((details, cb) => {
    const h = details.responseHeaders || {};
    if (/^https?:/.test(details.url)) {
      for (const k of Object.keys(h)) if (k.toLowerCase().startsWith('access-control-')) delete h[k];
      h['Access-Control-Allow-Origin'] = ['*'];
      h['Access-Control-Allow-Headers'] = ['*'];
    }
    cb({ responseHeaders: h });
  });
}

function setupMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: 'My TV',
      submenu: [
        { role: 'about', label: 'À propos de My TV' },
        { type: 'separator' },
        { label: 'Réglages…', accelerator: 'CmdOrCtrl+,', click: () => win && win.webContents.send('menu', 'settings') },
        { type: 'separator' },
        { role: 'hide', label: 'Masquer My TV' },
        { role: 'hideOthers', label: 'Masquer les autres' },
        { role: 'unhide', label: 'Tout afficher' },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter My TV' },
      ],
    }] : []),
    {
      label: 'Édition',
      submenu: [
        { role: 'undo', label: 'Annuler' },
        { role: 'redo', label: 'Rétablir' },
        { type: 'separator' },
        { role: 'cut', label: 'Couper' },
        { role: 'copy', label: 'Copier' },
        { role: 'paste', label: 'Coller' },
        { role: 'selectAll', label: 'Tout sélectionner' },
      ],
    },
    {
      label: 'Présentation',
      submenu: [
        { label: 'Rechercher', accelerator: 'CmdOrCtrl+F', click: () => win && win.webContents.send('menu', 'search') },
        { label: 'Actualiser les listes', accelerator: 'CmdOrCtrl+R', click: () => win && win.webContents.send('menu', 'refresh') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' },
        { role: 'resetZoom', label: 'Taille réelle' },
        { role: 'zoomIn', label: 'Agrandir' },
        { role: 'zoomOut', label: 'Réduire' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: 'Outils de développement' },
      ],
    },
    { role: 'windowMenu', label: 'Fenêtre' },
  ];
  if (!isMac) template[1].submenu.push({ type: 'separator' }, { label: 'Réglages…', accelerator: 'Ctrl+,', click: () => win && win.webContents.send('menu', 'settings') });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- échanges avec la page ----
ipcMain.handle('cache:get', (_e, key) => {
  try { return fs.readFileSync(path.join(cacheDir(), safeKey(key) + '.json'), 'utf8'); } catch { return null; }
});
ipcMain.handle('cache:set', (_e, key, text) => {
  try { fs.writeFileSync(path.join(cacheDir(), safeKey(key) + '.json'), text); return true; } catch { return false; }
});
ipcMain.handle('cache:clear', () => {
  try { fs.rmSync(cacheDir(), { recursive: true, force: true }); } catch {}
  return true;
});
ipcMain.handle('open:external', (_e, url) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
});
// Ouvre un flux dans VLC (s'il est installé) quand le format n'est pas lisible ici
ipcMain.handle('vlc:available', () => Vlc.available());
ipcMain.handle('vlc:play', (_e, o) => Vlc.play(o || {}));
ipcMain.handle('vlc:stop', () => Vlc.stop());
ipcMain.handle('open:vlc', (_e, url) => new Promise((resolve) => {
  if (Vlc.available()) { Vlc.play({ url }).then((r) => resolve(!!r.ok)); return; }
  if (process.platform === 'darwin') {
    const p = spawn('open', ['-a', 'VLC', url]);
    p.on('exit', (code) => resolve(code === 0));
    p.on('error', () => resolve(false));
    return;
  }
  if (process.platform === 'win32') {
    const dirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
    const vlc = dirs.map((d) => path.join(d, 'VideoLAN', 'VLC', 'vlc.exe')).find((f) => fs.existsSync(f));
    if (!vlc) return resolve(false);
    try { spawn(vlc, [url], { detached: true, stdio: 'ignore' }).unref(); resolve(true); } catch { resolve(false); }
    return;
  }
  resolve(false);
}));
ipcMain.handle('power:block', (_e, on) => {
  if (on && sleepBlock === null) sleepBlock = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && sleepBlock !== null) { powerSaveBlocker.stop(sleepBlock); sleepBlock = null; }
});
ipcMain.handle('tc:available', () => Tc.available());
ipcMain.handle('tc:probe', (_e, url) => Tc.probe(url));
ipcMain.handle('tc:url', (_e, url, start, info, live, encode) => Tc.makeUrl(url, start, info, live, encode));
ipcMain.handle('tc:lastError', () => Tc.lastError || '');
ipcMain.handle('tc:stop', () => Tc.stopAll());
ipcMain.handle('win:fullscreen', (_e, on) => {
  if (!win) return false;
  if (typeof on === 'boolean') win.setFullScreen(on);
  return win.isFullScreen();
});

app.whenReady().then(() => {
  setupNetwork();
  setupMenu();
  Tc.start();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { Tc.stopAll(); if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { Tc.stopAll(); Vlc.stop(); });
