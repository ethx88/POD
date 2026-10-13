import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { normalizeProvenancePath } from './cutout.mjs';
const root=path.resolve('artifacts/material-v3/compiled');
const dest=path.resolve('public/mockup-templates/v4');
await fs.mkdir(path.join(dest,'layers'),{recursive:true});
// Rebuilding the five legacy templates must preserve independently published kinds.
const existing=JSON.parse(await fs.readFile(path.join(dest,'manifest.json'),'utf8').catch(error=>{
  if(error.code==='ENOENT')return '{}';
  throw error;
}));
const manifest={...existing,version:4,revision:'native-alpha-v4',colorIndependent:true,backgroundIndependent:true,base:'separate-background-and-product-color',coverage:'native-source-alpha',products:{...existing.products}};
for(const kind of ['tshirt','sweatshirt','hoodie','mug','tote']){
  const files={};
  for(const [name,input,output] of [['photo','master-white.png',`${kind}.png`],['material','material.png',`layers/${kind}-material.png`],['optical','optical.png',`layers/${kind}-optical.png`],['shadow','shadow.png',`layers/${kind}-shadow.png`],['coverage','source.png',`layers/${kind}-source.png`],['backdrop','backdrop.png',`layers/${kind}-backdrop.png`]]){
    const views=await Promise.all(['front','back'].map(view=>fs.readFile(path.join(root,kind,view,input))));
    const data=await sharp({create:{width:2048,height:1024,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite(views.map((input,i)=>({input,left:i*1024,top:0}))).png({compressionLevel:9}).toBuffer();
    await fs.writeFile(path.join(dest,output),data);
    files[name]={file:output,sha256:crypto.createHash('sha256').update(data).digest('hex')};
  }
  const provenance=await Promise.all(['front','back'].map(async view=>{
    const entry=JSON.parse(await fs.readFile(path.join(root,kind,view,'manifest.json'),'utf8'));
    return {...entry,sourcePath:normalizeProvenancePath(entry.sourcePath)};
  }));
  manifest.products[kind]={files,views:Object.fromEntries(['front','back'].map((v,i)=>[v,provenance[i]]))};
}
await fs.writeFile(path.join(dest,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log('Published native-alpha-v4 templates');
