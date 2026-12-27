import {execFileSync} from 'node:child_process';

const cli = process.env.NSH_CLI || 'nsh';
const version = execFileSync(cli,['--version'],{encoding:'utf8'}).trim();
if (!/^nsh 0\.11\.1\b/.test(version)) throw Error('Expected NSH 0.11.1, found '+version);
for (const args of [
  ['check','native'], ['test','native'],
  ['package','native','--target','windows','--out','release/workspace']
]) execFileSync(cli,args,{stdio:'inherit'});
