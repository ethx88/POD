const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async context => {
  const architecture = {0:'ia32',1:'x64',2:'armv7l',3:'arm64'}[context.arch];
  if (!architecture) throw new Error('Unsupported build architecture');
  const suffix = `${context.electronPlatformName}-${architecture}`;
  const resources = context.electronPlatformName==='darwin'
    ? path.join(context.appOutDir,`${context.packager.appInfo.productFilename}.app`,'Contents','Resources')
    : path.join(context.appOutDir,'resources');
  const modules = path.join(resources,'app.asar.unpacked','node_modules');
  for (const name of ['sharp','@openai/codex','@anthropic-ai/claude-agent-sdk']) {
    const manifest = JSON.parse(await fs.readFile(path.join(modules,name,'package.json'),'utf8'));
    for (const dependency of Object.keys(manifest.optionalDependencies||{})) {
      if (dependency.endsWith(`-${suffix}`)) {
        await fs.access(path.join(modules,dependency,'package.json'));
      } else {
        await fs.rm(path.join(modules,dependency),{recursive:true,force:true});
      }
    }
  }
};
