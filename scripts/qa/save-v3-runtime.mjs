import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const evaluate=script=>JSON.parse(execFileSync('chrome-use',['--session','pod-final-cdp','eval',script,'--json'],{encoding:'utf8',maxBuffer:16e6})).data.result;
const summary=evaluate('({results:window.__photoQA.result.results.map(({image,...r})=>r),glbRequests:window.__photoQA.result.glbRequests})');
fs.mkdirSync('artifacts/material-v3/runtime',{recursive:true});
for(let i=0;i<summary.results.length;i++){
 const r=summary.results[i];const data=evaluate(`window.__photoQA.result.results[${i}].image`);
 fs.writeFileSync(`artifacts/material-v3/runtime/${r.kind}-${r.view}.png`,Buffer.from(data.split(',')[1],'base64'));
}
fs.writeFileSync('artifacts/material-v3/runtime/evidence.json',JSON.stringify(summary,null,2)+'\n');
console.log(`Saved ${summary.results.length} native Electron renderer outputs; GLB requests ${summary.glbRequests}`);
