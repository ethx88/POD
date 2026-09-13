import {execFileSync} from 'node:child_process';import fs from 'node:fs';
const evaluate=script=>JSON.parse(execFileSync('chrome-use',['--session','pod-final-cdp','eval',script,'--json'],{encoding:'utf8',maxBuffer:16e6})).data.result;
const summary=evaluate('({results:window.__backgroundQA.result.results,posterBackground:window.__backgroundQA.result.posterBackground,images:window.__backgroundQA.result.images.map(({image,...r})=>r)})');
fs.mkdirSync('artifacts/material-v3/background-runtime',{recursive:true});
for(let i=0;i<summary.images.length;i++){const r=summary.images[i];const data=evaluate(`window.__backgroundQA.result.images[${i}].image`);fs.writeFileSync(`artifacts/material-v3/background-runtime/${r.kind}-${r.background.slice(1)}.png`,Buffer.from(data.split(',')[1],'base64'));}
fs.writeFileSync('artifacts/material-v3/background-runtime/evidence.json',JSON.stringify(summary,null,2)+'\n');console.log(`Saved ${summary.results.length} background compositions; max pixel error ${Math.max(...summary.results.map(r=>r.maxError))}`);
