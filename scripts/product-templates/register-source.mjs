// Register generated originals without editing their pixels. Input: JSON array on stdin.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
let input='';for await(const chunk of process.stdin)input+=chunk;
const root='assets/product-sources/expansion-15';await fs.mkdir(root,{recursive:true});
const manifestPath=path.join(root,'provenance.json');
const manifest=JSON.parse(await fs.readFile(manifestPath,'utf8').catch(()=>'{"sources":[]}'));
for(const entry of JSON.parse(input)) {
  if(!/^[a-z]+(?:-[a-z]+)*-(front|back)$/.test(entry.name))throw Error('Invalid source name');
  const version=entry.version||1;
  const dest=path.join(root,`${entry.name}-v${version}.png`);
  const bytes=await fs.readFile(entry.original);
  const sha256=crypto.createHash('sha256').update(bytes).digest('hex');
  const existing=await fs.readFile(dest).catch(()=>null);
  if(existing&&!existing.equals(bytes))throw Error(`Refusing overwrite ${dest}`);
  await fs.writeFile(dest,bytes);
  const m=await sharp(bytes).metadata();
  const record={...entry,path:dest,tool:'image_gen',sha256,width:m.width,height:m.height,channels:m.channels,hasAlpha:m.hasAlpha,status:'generated-review-pending'};
  const previous=manifest.sources.findIndex(s=>s.path===dest);
  if(previous>=0)manifest.sources[previous]=record;else manifest.sources.push(record);
}
manifest.updatedAt=new Date().toISOString();
await fs.writeFile(manifestPath,JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({sources:manifest.sources.length}));
