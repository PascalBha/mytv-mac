// Signature « ad hoc » (gratuite, sans compte Apple) : sans elle, un Mac à puce Apple
// refuse d'ouvrir l'appli téléchargée (« endommagée »). Appelé par electron-builder après l'assemblage.
const { execSync } = require('child_process');
const path = require('path');

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  console.log(`Signature ad hoc : ${app}`);
  execSync(`codesign --force --deep --sign - "${app}"`, { stdio: 'inherit' });
};
