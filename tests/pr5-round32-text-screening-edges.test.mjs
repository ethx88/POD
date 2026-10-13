import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {startServer} from '../server/index.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
import {textRasterDimensions,planTextRaster,assertRenderedTextRaster,TEXT_RASTER_LIMITS} from '../shared/text-raster-budget.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
const ids=['personal-name','calendar-user-note','calendar-date-user','calendar-cover-title-personal'];
const layers=()=>ids.map(id=>({id,type:'text',text:`Personal ${id}`,font:'Lora',weight:400,sizePt:18,color:'#123456',align:'center',tracking:0,visible:true,locked:false,x:.1,y:.2,width:.8,height:.1,rotation:0}));
const surface={id:'front',name:'Personal panel',kind:'flat',widthMm:200,heightMm:220,dpi:300,safeInsetMm:5,handleGapMm:0,views:['front']};
function fixtureProduct() {
  const type=createProductType('tshirt','personal-type','Personal');type.surfaces=[structuredClone(surface)];
  const product=createCatalogProduct(type,{id:'design',title:'Personal',imageUrl:''},{id:'personal'});product.exportWidth=2480;product.exportHeight=3508;product.catalog.layouts[0].layers=layers();return product;
}
const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
async function reference(product) {
  const {width,height}=textRasterDimensions(product,surface),size=18*25.4/72/surface.heightMm*height;
  const boxWidth=Math.round(.8*width),boxHeight=Math.round(.1*height),composites=[],metrics=[];
  for(const layer of layers()) {
    const markup=`<span font_family="Lora" weight="400" size="${Math.round(size*1024)}" foreground="#123456" letter_spacing="0">${layer.text}</span>`;
    const raster=await sharp({text:{text:markup,rgba:true,dpi:72},limitInputPixels:4_000_000}).png().toBuffer({resolveWithObject:true});
    metrics.push({id:layer.id,width:raster.info.width,height:raster.info.height,pixels:raster.info.width*raster.info.height});
    const box=await sharp({create:{width:boxWidth,height:boxHeight,channels:4,background:'#00000000'}}).composite([{input:raster.data,left:Math.round((boxWidth-raster.info.width)/2),top:Math.round((boxHeight-raster.info.height)/2)}]).png().toBuffer();
    composites.push({input:box,left:Math.round(width/2-boxWidth/2),top:Math.round(height*.25-boxHeight/2)});
  }
  return {metrics,width,height,size,png:await sharp({create:{width,height,channels:4,background:'#00000000'}}).composite(composites).png().toBuffer()};
}
test('full four 18pt personal layers have bounded actual Pango raster despite a four-em screen edge above 8192',async()=>{
  const product=fixtureProduct(),measured=await reference(product),largest=measured.metrics.at(-1);
  assert.ok(largest.width<TEXT_RASTER_LIMITS.dimension&&largest.pixels<TEXT_RASTER_LIMITS.linePixels);
  const estimatedWidth=Math.ceil(measured.size*(4*layers().at(-1).text.length)+8);assert.ok(estimatedWidth>8192);
  const plans=layers().map(layer=>planTextRaster(layer,measured.width,measured.height,surface));assert.ok(plans.reduce((sum,plan)=>sum+plan.estimatedPixels,0)<TEXT_RASTER_LIMITS.requestPixels);
  const before=structuredClone(product),actual=await renderPrintArtworkView({assetById:async()=>null},{product,slots:[]},{});
  assert.equal(digest(await sharp(actual).ensureAlpha().raw().toBuffer()),digest(await sharp(measured.png).ensureAlpha().raw().toBuffer()),'guard change preserves independently rasterized 18pt full-text pixels');assert.deepEqual(product,before);
  if(process.env.POD_QA_ARTIFACT_DIR){await fs.mkdir(process.env.POD_QA_ARTIFACT_DIR,{recursive:true});await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'personal-18pt.png'),actual);await fs.writeFile(path.join(process.env.POD_QA_ARTIFACT_DIR,'personal-18pt-metrics.json'),JSON.stringify({surface,size:measured.size,canvas:[measured.width,measured.height],estimatedWidth,metrics:measured.metrics,sha256:digest(await sharp(actual).ensureAlpha().raw().toBuffer())},null,2)+'\n');}
});
test('actual product API accepts and reopens all four full 18pt personal layers without changing text or font',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round32-screen-edge-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const product=fixtureProduct();await app.store.upsert('productTypes',product.catalog.typeSnapshot);const response=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(product)});
  assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.deepEqual(saved.catalog.layouts[0].layers,layers());
  await app.close();app=await startServer({dataDir:dir});assert.deepEqual((await app.store.get('products',product.id)).catalog.layouts[0].layers,layers());
});
test('screen pixel costs and independent actual dimension cap still reject dangerous text',()=>{
  for(const text of ['W'.repeat(5000),'漢'.repeat(5000),'🌈'.repeat(2500),'a'+'\u0301'.repeat(1000),'\t'.repeat(2000)+'A',Array(65).fill('A').join('\n')])assert.throws(()=>planTextRaster({...layers()[0],text,sizePt:5000,tracking:1000},2400,2400,surface),/budget/);
  assert.throws(()=>assertRenderedTextRaster({width:8193,height:1},0,{actualPixels:0}),/actual dimensions/);
  assert.doesNotThrow(()=>assertRenderedTextRaster({width:8192,height:1},0,{actualPixels:0}));
});
