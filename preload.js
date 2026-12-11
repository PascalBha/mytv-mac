// Pont entre la page et le Mac (cache disque, VLC, plein écran, veille)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mac', {
  isMac: process.platform === 'darwin',
  isWin: process.platform === 'win32',
  cacheGet: (key) => ipcRenderer.invoke('cache:get', key),
  cacheSet: (key, text) => ipcRenderer.invoke('cache:set', key, text),
  cacheClear: () => ipcRenderer.invoke('cache:clear'),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  openVlc: (url) => ipcRenderer.invoke('open:vlc', url),
  keepAwake: (on) => ipcRenderer.invoke('power:block', on),
  fullscreen: (on) => ipcRenderer.invoke('win:fullscreen', on),
  onFullscreen: (cb) => ipcRenderer.on('fullscreen', (_e, v) => cb(v)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, v) => cb(v)),
  vlc: {
    available: () => ipcRenderer.invoke('vlc:available'),
    play: (o) => ipcRenderer.invoke('vlc:play', o),
    stop: () => ipcRenderer.invoke('vlc:stop'),
    onProgress: (cb) => ipcRenderer.on('vlc:progress', (_e, v) => cb(v)),
    onExit: (cb) => ipcRenderer.on('vlc:exit', (_e, v) => cb(v)),
  },
  transcode: {
    available: () => ipcRenderer.invoke('tc:available'),
    probe: (url) => ipcRenderer.invoke('tc:probe', url),
    url: (url, start, info, live, encode) => ipcRenderer.invoke('tc:url', url, start, info, live, encode),
    lastError: () => ipcRenderer.invoke('tc:lastError'),
    stop: () => ipcRenderer.invoke('tc:stop'),
  },
});
