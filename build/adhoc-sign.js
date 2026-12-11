// Signature « ad hoc » (gratuite, sans compte Apple) : sans elle, un Mac à puce Apple
// refuse d'ouvrir l'appli téléchargée (« endommagée »). Appelé par electron-builder après l'assemblage.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  // ffmpeg d'abord (sinon macOS le bloque au lancement), puis l'appli entière
  const ff = path.join(app, 'Contents', 'Resources', 'ffmpeg', 'ffmpeg');
  if (fs.existsSync(ff)) {
    fs.chmodSync(ff, 0o755);
    console.log(`Signature ad hoc : ${ff}`);
    execSync(`codesign --force --sign - "${ff}"`, { stdio: 'inherit' });
  } else {
    console.warn('Attention : ffmpeg absent de l\'appli');
  }
  // VLC est déjà signé par VideoLAN ; on le resigne pour que l'ensemble reste cohérent
  const vlc = path.join(app, 'Contents', 'Resources', 'vlc', 'VLC.app');
  if (fs.existsSync(vlc)) {
    try { execSync(`codesign --force --deep --sign - "${vlc}"`, { stdio: 'inherit' }); }
    catch (e) { console.warn('Signature de VLC impossible (non bloquant) :', e.message); }
  } else {
    console.warn('Attention : VLC absent de l\'appli');
  }
  console.log(`Signature ad hoc : ${app}`);
  execSync(`codesign --force --deep --sign - "${app}"`, { stdio: 'inherit' });
};
