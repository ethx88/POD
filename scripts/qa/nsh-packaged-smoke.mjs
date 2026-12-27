import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,access,readFile,writeFile,unlink,mkdir} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {runner,service} from '../windows-service.mjs';

const root=await mkdtemp(path.join(os.tmpdir(),'pod-nsh-smoke-'));
const evidence=path.resolve(process.argv[2]||'release/windows-runtime.json');
const screenshot=path.resolve(process.argv[3]||'release/windows-runtime.png');
await mkdir(path.dirname(evidence),{recursive:true});
const marker='smoke-'+Date.now();
await access(runner);
await assert.rejects(access(path.join(service,'node_modules/electron')),{code:'ENOENT'});
for (const restart of [false,true]) {
  const file=path.join(root,'runtime.json');
  if (restart) await unlink(file);
  const app=spawn(runner,[],{env:{...process.env,POD_DATA_DIR:root,POD_DOWNLOAD_DIR:path.join(root,'downloads')}});
  const exited=once(app,'exit');
  try {
    let state,runtime,origin;
    for(let i=0;i<120;i++) {
      assert.equal(app.exitCode,null,'runner exited during startup');
      await delay(250);
      try {
        runtime=JSON.parse(await readFile(file,'utf8'));
        origin='http://127.0.0.1:'+runtime.port;
        state=await (await fetch(origin+'/api/state')).json();
        break;
      } catch {}
    }
    assert.equal(new Set(state?.productTypes.map(row=>row.kind)).size,51);
    if (restart) assert.ok(state.designs.some(row=>row.id===marker));
    else {
      const response=await fetch(origin+'/api/records/designs',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({id:marker,title:'NSH restart fixture'})});
      assert.ok(response.ok);
    }
    await delay(1600);
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File','scripts/qa/nsh-window.ps1',
      String(app.pid),restart?screenshot:'close',String(runtime.pid)],{windowsHide:true,stdio:'inherit'});
    const [code]=await Promise.race([exited,delay(10000,null,{ref:false}).then(()=>{throw Error('Window failed to close');})]);
    assert.equal(code,0);
  } finally {if(app.exitCode===null) app.kill();}
}
const picture=sharp(screenshot);
const {width,height}=await picture.metadata();
assert.ok(width>=1000 && height>=640);
assert.ok((await picture.stats()).channels[0].stdev>20,'Unexpected blank screen');
await writeFile(evidence,JSON.stringify({runner,marker,width,height,kinds:51,startupVerified:true,
  apiVerified:true,restartVerified:true,screenshot},null,2));
console.log('Packaged NSH startup, local API and restart passed.');
