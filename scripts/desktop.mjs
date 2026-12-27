import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {runner} from './windows-service.mjs';
const windows=process.platform==='win32';
if(windows && (!existsSync(runner) || !existsSync('release/nsh/POD Studio/nsh/assets/service/node.exe'))) {
  await import('./build-workspace.mjs');
}
const executable=windows ? runner : (await import('electron')).default;
const child=spawn(executable,windows?[]:['.'],{stdio:'inherit'});
child.on('exit',code=>{process.exitCode=code ?? 1;});
