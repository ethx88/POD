const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

// npm installs only host optional dependencies. Add the locked target binaries
// before electron-builder scans production dependencies for a cross-platform build.
module.exports = async context => {
  const platform = context.electronPlatformName;
  const architecture = {0:'ia32',1:'x64',2:'armv7l',3:'arm64'}[context.arch];
  if (!architecture) throw new Error(`Unsupported build architecture: ${context.arch}`);
  const root = context.packager.projectDir;
  const suffix = `${platform}-${architecture}`;
  const manifests = ['sharp','@openai/codex','@anthropic-ai/claude-agent-sdk'];
  for (const name of manifests) {
    const manifest = JSON.parse(await fs.readFile(path.join(root,'node_modules',name,'package.json'),'utf8'));
    const targets = Object.entries(manifest.optionalDependencies||{}).filter(([dependency])=>dependency.endsWith(`-${suffix}`));
    if (!targets.length) throw new Error(`No native ${suffix} dependency for ${name}`);
    for (const [dependency,spec] of targets) {
      const destination = path.join(root,'node_modules',dependency);
      const expected = spec.replace(/^npm:/,'').split('@').at(-1);
      try { const existing = JSON.parse(await fs.readFile(path.join(destination,'package.json'),'utf8')); if(existing.version===expected) continue; } catch {}
      const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'pod-native-'));
      try {
        const packageSpec = spec.startsWith('npm:') ? spec.slice(4) : `${dependency}@${spec}`;
        const output = execFileSync(process.platform==='win32'?'npm.cmd':'npm',['pack',packageSpec,'--json','--ignore-scripts','--pack-destination',temporary],{encoding:'utf8',shell:process.platform==='win32'});
        const archive = path.join(temporary,JSON.parse(output)[0].filename);
        await fs.mkdir(destination,{recursive:true});
        execFileSync('tar',['-xzf',archive,'--strip-components=1','-C',destination]);
        const installed = JSON.parse(await fs.readFile(path.join(destination,'package.json'),'utf8'));
        if(installed.version!==expected) throw new Error(`Unexpected native version for ${dependency}`);
        console.log(`Prepared ${dependency}@${installed.version}`);
      } finally { await fs.rm(temporary,{recursive:true,force:true}); }
    }
  }
};
