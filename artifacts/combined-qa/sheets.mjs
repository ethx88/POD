import sharp from 'sharp';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {PRODUCT_KINDS} from '../../shared/product-kinds.mjs';
process.chdir(import.meta.dirname);
const results=JSON.parse(fs.readFileSync('render/results.json'));
assert.equal(results.length,408);
assert.equal(new Set(results.map(r=>r.kind+r.color+r.view)).size,408);
console.log('MAE',Math.max(...results.map(r=>r.exportMeanError)),results.filter(r=>r.printable).length);
for(const [name,kinds] of [['originals',PRODUCT_KINDS.slice(0,26)],['additions',PRODUCT_KINDS.slice(26)]]){
 let parts=[],details=[];
 for(const [i,k] of kinds.entries()){
 const left=i%4*340,top=Math.floor(i/4)*204;
 parts.push({left,top:top+164,input:Buffer.from('<svg width="336" height="36"><text x="168" y="23" text-anchor="middle" font-family="Segoe UI" font-size="17" fill="#14263b">'+k+'</text></svg>')});
 for(const [j,v] of ['front','back'].entries()){
 const src='render/'+k+'-'+v+'-'+(j?'ffffff':'172231')+'.webp';
 parts.push({left:left+168*j,top,input:await sharp(src).resize(164,164,{fit:'contain'}).png().toBuffer()});
 if(name==='additions'){
 const {data}=await sharp('../../public/mockup-templates/v4/layers/'+k+'-source.png').extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
 let x=1024,y=512;for(let row=400;row<625;row++)for(let col=0;col<x;col++)if(data[row*2048+1024*j+col]>150){x=col;y=row;break}
 details.push({left:left+168*j,top,input:await sharp(src).extract({left:Math.max(x-20,0),top:y-20,width:41,height:41}).resize(164,164,{kernel:'nearest'}).png().toBuffer()});
 }
 }
 }
 for(const [file,items] of [[name,parts],...(details.length?[['edges',[...details,...parts.filter(p=>p.top%204===164)]]]:[])])await sharp({create:{width:1360,height:1428,channels:3,background:'#fafafa'}}).composite(items).webp({quality:94}).toFile(file+'.webp');
}
