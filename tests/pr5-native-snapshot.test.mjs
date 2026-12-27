import { PHOTO_PRODUCT_KINDS } from '../shared/product-kinds.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { mkdtemp, rm, cp, mkdir, readFile, writeFile, readdir, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderNativeSnapshotView } from '../server/native-snapshot.mjs';
import { renderArtwork, renderPrintArtworkView } from '../server/storefront.mjs';
import { createProductType, createCatalogProduct } from '../shared/catalog.mjs';
import { PRODUCT_SURFACES } from '../src/lib/product-surfaces.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const raw = async buffer => sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject: true});
const png = (color, width=320, height=320) => sharp({create:{width,height,channels:4,background:color}}).png().toBuffer();
const pixel = (image, x, y) => [...image.data.subarray((y*image.info.width+x)*4,(y*image.info.width+x)*4+4)];
async function layer(url, view, size) {
  const file = path.join(repo,'public',url), meta = await sharp(file).metadata();
  return sharp(file).extract({left:view==='back'?meta.width/2:0,top:0,width:meta.width/2,height:meta.height}).resize(size,size).png().toBuffer();
}

test('native PNGs preserve every calibrated contour, material, and exactly one alpha across colors and backgrounds', async () => {
  assert.deepEqual(Object.keys(PRODUCT_SURFACES).sort(), [...PHOTO_PRODUCT_KINDS].sort());
  const transparent = await png('#00000000');
  for (const kind of Object.keys(PRODUCT_SURFACES)) for (const view of ['front','back']) {
    const surface = PRODUCT_SURFACES[kind][view];
    const size=320, color = view === 'front' ? '#f7f4ee' : '#172231', background = view === 'front' ? '#23647b' : '#c97b45';
    const output = await renderNativeSnapshotView({kind,color,mockupBackgroundColor:background,exportWidth:size,exportHeight:size},view,transparent);
    const coverage = await layer(surface.coverageLayerUrl,view,size), optical = await layer(surface.materialLayerUrl,view,size), shadow = await layer(surface.shadowLayerUrl,view,size);
    const product = surface.preserveSourceColor ? coverage : await sharp({create:{width:size,height:size,channels:4,background:color}}).composite([{input:optical},{input:coverage,blend:'dest-in'}]).png().toBuffer();
    const reference = await sharp({create:{width:size,height:size,channels:4,background}}).composite([{input:shadow},{input:product}]).png().toBuffer();
    assert.deepEqual((await raw(output)).data,(await raw(reference)).data,`${kind}/${view}: shared native layers, single alpha and source-color policy`);
    const image=await raw(output), mask=await raw(coverage);
    assert.deepEqual(pixel(image,0,0).slice(0,3),background.slice(1).match(/../g).map(hex=>parseInt(hex,16)));
    let partial=0,opaque=0,empty=0;
    for(let offset=3;offset<mask.data.length;offset+=4) {const a=mask.data[offset];if(a===0)empty++;else {if(a>=240)opaque++;if(a<255)partial++;}}
    assert.ok(partial>0 && opaque>500 && empty>500,`${kind}/${view}: actual native contour includes translucent edges and open background`);
  }
});

test('mug native PNG ink follows curved calibrated surface and never fills handle holes or background', async () => {
  const surface=PRODUCT_SURFACES.mug.front, size=600;
  const data=Buffer.alloc(300*338*4);
  // Horizontal line on a print canvas matching the calibrated mug region aspect.
  for(let y=160;y<174;y++)for(let x=0;x<300;x++){const o=(y*300+x)*4;data[o]=255;data[o+2]=255;data[o+3]=255;}
  const flat=await sharp(data,{raw:{width:300,height:338,channels:4}}).png().toBuffer();
  const product={kind:'mug',color:'#ffffff',mockupBackgroundColor:'#23647b',exportWidth:size,exportHeight:size};
  const blank=await raw(await renderNativeSnapshotView(product,'front',await png('#00000000')));
  const inked=await raw(await renderNativeSnapshotView(product,'front',flat));
  const mask=await raw(await layer(surface.coverageLayerUrl,'front',size));
  let changed=0, holePixels=0;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
    const o=(y*size+x)*4;
    if(mask.data[o+3]===0) {assert.deepEqual(pixel(inked,x,y),pixel(blank,x,y));if(x>size*.6&&x<size*.85&&y>size*.3&&y<size*.7)holePixels++;}
    if(!pixel(inked,x,y).every((value,i)=>value===pixel(blank,x,y)[i])){changed++;assert.ok(x>=size*.18&&x<=size*.58&&y>=size*.28&&y<=size*.73);}
  }
  assert.ok(changed>500);assert.ok(holePixels>100);
  const meanY = x => {let sum=0,count=0;for(let y=180;y<420;y++){const p=pixel(inked,x,y),b=pixel(blank,x,y);if(p[0]-p[1]>70&&p[2]-p[1]>70&&!p.every((v,i)=>v===b[i])){sum+=y;count++;}}assert.ok(count>0);return sum/count;};
  assert.ok(meanY(Math.round(size*.38))>meanY(Math.round(size*.23))+2,'horizontal ink bows with the ceramic cylinder, rather than a flat rectangle');
});

test('sole back printable surface receives slots once and snapshot renders the authored back native view',async()=>{
  const type=createProductType('tshirt','sole-back-type','Back shirt');
  type.surfaces=type.surfaces.filter(surface=>surface.id==='back');
  const product=createCatalogProduct(type,{id:'design',title:'Blank',imageUrl:''},{id:'back-product'});
  product.exportWidth=600;product.exportHeight=600;
  const slot={id:'photo',label:'Photo',type:'image',required:false,x:.3,y:.3,width:.3,height:.3,fit:'cover'};
  const template={product,slots:[slot]}, values={photo:{type:'image',assetId:'photo'}};
  const buffer=await png('#ff00ff'), temporary=await mkdtemp(path.join(os.tmpdir(),'sole-back-'));
  try {
    const file=path.join(temporary,'photo.png');await writeFile(file,buffer);
    const store={assetById:async()=>({path:file})};
    const front=await raw(await renderPrintArtworkView(store,template,values,'front'));
    assert.equal(front.data.filter((value,index)=>index%4===3&&value>0).length,0,'synthetic front has no slot ink');
    const back=await renderPrintArtworkView(store,template,values,'back');
    const backPixels=await raw(back);assert.ok(backPixels.data.filter((value,index)=>index%4===3&&value>0).length>1000);
    const snapshot=await renderArtwork(store,template,values);
    assert.deepEqual((await raw(snapshot)).data,(await raw(await renderNativeSnapshotView(product,'back',back))).data);
    assert.equal((await sharp(snapshot).metadata()).width,600,'no synthetic front panel accompanies sole-back design');
  } finally {await rm(temporary,{recursive:true,force:true});}
});

test('disposable prepared container packages exact registry and every v4 asset with no GLB and renders imported PNG',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'native-container-'));t.after(()=>rm(temp,{recursive:true,force:true}));
  for(const directory of ['server','shared','src/lib','public/storefront','public/samples','public/mockup-templates/v4','assets/storefront-fonts'])await cp(path.join(repo,directory),path.join(temp,directory),{recursive:true});
  await mkdir(path.join(temp,'deploy/cloudflare/scripts'),{recursive:true});
  const script=path.join(temp,'deploy/cloudflare/scripts/prepare-container.mjs');await writeFile(script,await readFile(path.join(repo,'deploy/cloudflare/scripts/prepare-container.mjs')));
  execFileSync(process.execPath,[script]);await symlink(path.join(repo,'node_modules'),path.join(temp,'node_modules'),process.platform==='win32'?'junction':'dir');
  const container=path.join(temp,'deploy/cloudflare/container');
  const entries=await readdir(path.join(repo,'public/mockup-templates/v4'),{recursive:true});
  let verified=0;
  for(const entry of entries){if(!entry.endsWith('.png')&&!entry.endsWith('.json'))continue;const source=await readFile(path.join(repo,'public/mockup-templates/v4',entry)),packed=await readFile(path.join(container,'public/mockup-templates/v4',entry));assert.equal(crypto.createHash('sha256').update(packed).digest('hex'),crypto.createHash('sha256').update(source).digest('hex'));verified++;}
  assert.ok(verified>=200,'all photos, alpha, optical, shadow and provenance manifests are packed');
  assert.equal(entries.some(entry=>entry.endsWith('.glb')),false);
  const module=await import(pathToFileURL(path.join(container,'server/native-snapshot.mjs')).href);
  const output=await module.renderNativeSnapshotView({kind:'mug',color:'#172231',exportWidth:320,exportHeight:320},'front',await png('#ff00ff'));
  assert.equal((await sharp(output).metadata()).format,'png');
  assert.match(await readFile(path.join(repo,'deploy/cloudflare/Dockerfile'),'utf8'),/^COPY container\/src \.\/src$/m);
});

test('desktop package files provide registry and native runtime resolves actual dist-only assets outside checkout',async t=>{
  const config=JSON.parse(await readFile(path.join(repo,'package.json'),'utf8'));
  assert.ok(config.build.files.includes('src/lib/product-surfaces.mjs'));
  assert.ok(config.build.files.includes('dist/**/*'));
  assert.equal(config.build.files.some(pattern=>pattern.startsWith('!dist/mockup-templates/v4')),false);
  const temporary=await mkdtemp(path.join(os.tmpdir(),'native-desktop-package-'));t.after(()=>rm(temporary,{recursive:true,force:true}));
  for(const directory of ['server','shared','src/lib'])await cp(path.join(repo,directory),path.join(temporary,directory),{recursive:true});
  // Use Vite's built static output, not the source public directory. The sandbox has no public assets.
  const built=path.join(repo,'dist/mockup-templates/v4');
  await cp(built,path.join(temporary,'dist/mockup-templates/v4'),{recursive:true});
  await symlink(path.join(repo,'node_modules'),path.join(temporary,'node_modules'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual(await readFile(path.join(temporary,'src/lib/product-surfaces.mjs')),await readFile(path.join(repo,'src/lib/product-surfaces.mjs')));
  const urls = new Set(Object.values(PRODUCT_SURFACES).flatMap(views => Object.values(views).flatMap(surface => [surface.templateUrl, surface.coverageLayerUrl, surface.materialLayerUrl, surface.shadowLayerUrl])));
  assert.equal(urls.size,PHOTO_PRODUCT_KINDS.length*4,'all native templates carry photo, coverage, optical and shadow files');
  for(const url of urls) {
    const packed = await readFile(path.join(temporary,'dist',url));
    const source = await readFile(path.join(repo,'public',url));
    assert.equal(crypto.createHash('sha256').update(packed).digest('hex'),crypto.createHash('sha256').update(source).digest('hex'),`${url}: built desktop assets preserve native bytes`);
  }
  const module=await import(pathToFileURL(path.join(temporary,'server/native-snapshot.mjs')).href);
  const input=await png('#ff00ff');
  for(const kind of PHOTO_PRODUCT_KINDS) {
    const product={kind,color:'#172231',exportWidth:320,exportHeight:320};
    assert.deepEqual((await raw(await module.renderNativeSnapshotView(product,'front',input))).data,(await raw(await renderNativeSnapshotView(product,'front',input))).data,`${kind}: actual dist-only packaged runtime matches native source renderer`);
  }
});
