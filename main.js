// My TV pour Mac — processus principal (fenêtre, menus, accès disque, ouverture dans VLC)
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
        { label: 'Réglages…', accelerator: 'Cmd+,', click: () => win && win.webContents.send('menu', 'settings') },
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
ipcMain.handle('open:vlc', (_e, url) => new Promise((resolve) => {
  if (process.platform !== 'darwin') return resolve(false);
  const p = spawn('open', ['-a', 'VLC', url]);
  p.on('exit', (code) => resolve(code === 0));
  p.on('error', () => resolve(false));
}));
ipcMain.handle('power:block', (_e, on) => {
  if (on && sleepBlock === null) sleepBlock = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && sleepBlock !== null) { powerSaveBlocker.stop(sleepBlock); sleepBlock = null; }
});
ipcMain.handle('win:fullscreen', (_e, on) => {
  if (!win) return false;
  if (typeof on === 'boolean') win.setFullScreen(on);
  return win.isFullScreen();
});

app.whenReady().then(() => {
  setupNetwork();
  setupMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
