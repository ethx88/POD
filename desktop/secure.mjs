import {spawn} from 'node:child_process';
import path from 'node:path';

// Only values created in the native namespace enter DPAPI. Nothing sensitive is
// placed in argv, the environment, a temporary file or diagnostics.
function protect(input, restore) {
  if(process.platform!=='win32') throw Error('Windows secure storage is required');
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$value=[Convert]::FromBase64String([Console]::ReadLine())',
    '$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$out=[Security.Cryptography.ProtectedData]::'+(restore?'Unprotect':'Protect')+'($value,$null,$scope)',
    '[Console]::Write([Convert]::ToBase64String($out))'
  ].join(';');
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Windows secure storage unavailable'));
    const child=spawn(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000,stdio:['pipe','pipe','ignore']});
    let output='';
    child.stdout.setEncoding('ascii');
    child.stdout.on('data',part=>{output+=part;});
    child.on('error',fail);
    child.stdin.on('error',fail);
    child.on('close',code=>code===0 && output ? resolve(output) : fail());
    child.stdin.end(input+'\n');
  });
}
export const encrypt=async text=>'dpapi:'+await protect(Buffer.from(text,'utf8').toString('base64'),false);
export async function decrypt(value) {
  if(typeof value!=='string' || !value.startsWith('dpapi:')) throw Error('Reconnect required');
  return Buffer.from(await protect(value.slice(6),true),'base64').toString('utf8');
}
