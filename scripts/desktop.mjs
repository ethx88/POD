import {spawn} from 'node:child_process';
import {readdirSync,statSync} from 'node:fs';
import electron from 'electron';

if (process.platform === 'win32') {
  const bundle = statSync('release/workspace/POD Studio/nsh/bundle.nshc',{throwIfNoEntry:false});
  const files = readdirSync('native').filter(name=>/\.(tsx?|json)$/.test(name));
  if (!bundle || files.some(name=>statSync('native/'+name).mtimeMs > bundle.mtimeMs)) {
    await import('./build-workspace.mjs');
  }
}
const child = spawn(electron,['.'],{stdio:'inherit'});
child.on('exit', code=>{process.exitCode=code ?? 1;});
