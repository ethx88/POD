import {execFileSync} from 'node:child_process';
import {copyFileSync,existsSync} from 'node:fs';
import {prepare,assemble,archive,runner} from './windows-service.mjs';

if (process.platform!=='win32' || process.arch!=='x64') throw Error('This package requires Windows x64');
const cli=process.env.NSH_CLI || 'nsh';
const version=execFileSync(cli,['--version'],{encoding:'utf8'}).trim();
if (!/^nsh 0\.11\.1\b/.test(version)) throw Error('Expected NSH 0.11.1, found '+version);
const run=(...args)=>execFileSync(cli,args,{stdio:'inherit'});
run('check','native');
run('test','native');
const deps=prepare();
if (!existsSync(runner) || process.argv.includes('--fresh')) {
  run('package','native','--target','windows','--out','release/nsh');
}
// Recompile the current app against the pinned Windows runner. Keep source
// maps outside the distribution and include all declared runtime capabilities.
run('build','native','--release','--out','release/bytecode');
for(const name of ['bundle.nshc','capabilities.json']) {
  copyFileSync('release/bytecode/'+name,'release/nsh/POD Studio/nsh/'+name);
}
assemble(deps);
if(process.argv.includes('--zip')) archive();
