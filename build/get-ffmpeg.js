// Télécharge ffmpeg pour Mac (puce Apple et Intel) ou pour Windows avant la compilation.
// ffmpeg sert à convertir le son AC3 / DTS des films et des chaînes, que le Mac ne lit pas tout seul.
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const RELEASE = 'b6.1.1';
const BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`;

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'mytv-mac-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 8) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} pour ${url}`)); }
      resolve(res);
    }).on('error', reject);
  });
}

async function fetchArch(os, arch) {
  const dir = path.join(__dirname, 'ffmpeg', `${os}-${arch}`);
  const out = path.join(dir, os === 'win' ? 'ffmpeg.exe' : 'ffmpeg');
  const asset = os === 'win' ? `ffmpeg-win32-${arch}.gz` : `ffmpeg-darwin-${arch}.gz`;
  if (fs.existsSync(out) && fs.statSync(out).size > 1e6) { console.log(`ffmpeg ${os}-${arch} : déjà présent`); return; }
  fs.mkdirSync(dir, { recursive: true });
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await get(`${BASE}/${asset}`);
      await new Promise((resolve, reject) => {
        const w = fs.createWriteStream(out, { mode: 0o755 });
        res.pipe(zlib.createGunzip()).on('error', reject).pipe(w).on('finish', resolve).on('error', reject);
      });
      fs.chmodSync(out, 0o755);
      console.log(`ffmpeg ${os}-${arch} : ${(fs.statSync(out).size / 1e6).toFixed(1)} Mo`);
      return;
    } catch (e) {
      console.warn(`ffmpeg ${arch}, essai ${attempt} : ${e.message}`);
      if (attempt === 3) throw e;
    }
  }
}

// « node get-ffmpeg.js mac » (puce Apple + Intel) ou « node get-ffmpeg.js win » (Windows 64 bits)
(async () => {
  const target = process.argv[2] || (process.platform === 'win32' ? 'win' : 'mac');
  if (target === 'win') await fetchArch('win', 'x64');
  else for (const arch of ['arm64', 'x64']) await fetchArch('mac', arch);
})().catch((e) => { console.error(e); process.exit(1); });
