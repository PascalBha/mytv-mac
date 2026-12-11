// Télécharge VLC (gratuit, VideoLAN) et le place dans build/vlc/<mac|win> avant la compilation.
// My TV s'en sert pour lire les films et les séries dans tous les formats.
// « node get-vlc.js mac » sur un Mac (GitHub), « node get-vlc.js win » sur Windows (GitHub).
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const VERSIONS = ['3.0.23', '3.0.22', '3.0.21'];
const BASE = 'https://download.videolan.org/pub/videolan/vlc';

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'mytv-build (curl compatible)' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 10) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} pour ${url}`)); }
      resolve(res);
    }).on('error', reject);
  });
}

async function download(url, out) {
  const res = await get(url);
  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(out);
    res.pipe(w).on('finish', resolve).on('error', reject);
    res.on('error', reject);
  });
  const mb = fs.statSync(out).size / 1e6;
  if (mb < 20) throw new Error(`fichier trop petit (${mb.toFixed(1)} Mo) : ${url}`);
  console.log(`Téléchargé : ${path.basename(out)} (${mb.toFixed(1)} Mo)`);
}

async function fetchFirst(names) {
  let last;
  for (const v of VERSIONS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const { url, file } = names(v);
      try { await download(url, file); return v; } catch (e) { last = e; console.warn(`VLC ${v} : ${e.message}`); }
    }
  }
  throw last;
}

async function mac() {
  const dest = path.join(__dirname, 'vlc', 'mac');
  if (fs.existsSync(path.join(dest, 'VLC.app', 'Contents', 'MacOS', 'VLC'))) { console.log('VLC Mac : déjà présent'); return; }
  fs.mkdirSync(dest, { recursive: true });
  const dmg = path.join(__dirname, 'vlc', 'vlc.dmg');
  await fetchFirst((v) => ({ url: `${BASE}/${v}/macosx/vlc-${v}-universal.dmg`, file: dmg }));
  const mnt = path.join(__dirname, 'vlc', 'mnt');
  fs.mkdirSync(mnt, { recursive: true });
  execSync(`yes | hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "${mnt}" "${dmg}"`, { stdio: 'inherit', shell: '/bin/bash' });
  try {
    execSync(`ditto "${path.join(mnt, 'VLC.app')}" "${path.join(dest, 'VLC.app')}"`, { stdio: 'inherit' });
  } finally {
    execSync(`hdiutil detach "${mnt}" -force`, { stdio: 'inherit' });
  }
  fs.rmSync(dmg, { force: true });
  console.log('VLC Mac prêt');
}

async function win() {
  const dest = path.join(__dirname, 'vlc', 'win');
  if (fs.existsSync(path.join(dest, 'vlc.exe'))) { console.log('VLC Windows : déjà présent'); return; }
  const tmp = path.join(__dirname, 'vlc', 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const zip = path.join(__dirname, 'vlc', 'vlc.zip');
  const v = await fetchFirst((ver) => ({ url: `${BASE}/${ver}/win64/vlc-${ver}-win64.zip`, file: zip }));
  // tar de Windows (bsdtar, lit les .zip) ; sinon PowerShell
  const bsdtar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(bsdtar)) execSync(`"${bsdtar}" -xf "${zip}" -C "${tmp}"`, { stdio: 'inherit' });
  else execSync(`powershell -NoProfile -Command "Expand-Archive -LiteralPath '${zip}' -DestinationPath '${tmp}' -Force"`, { stdio: 'inherit' });
  // le zip contient un dossier « vlc-3.0.x » : on le renomme en « win »
  const inner = fs.readdirSync(tmp).map((d) => path.join(tmp, d)).find((d) => fs.existsSync(path.join(d, 'vlc.exe')));
  if (!inner) throw new Error('vlc.exe introuvable dans le zip');
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(inner, dest);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(zip, { force: true });
  console.log(`VLC Windows ${v} prêt`);
}

(async () => {
  const target = process.argv[2] || (process.platform === 'win32' ? 'win' : 'mac');
  if (target === 'win') await win(); else await mac();
})().catch((e) => { console.error(e); process.exit(1); });
