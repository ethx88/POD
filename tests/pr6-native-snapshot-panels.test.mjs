import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {resolvePrintSurface} from '../shared/print-layout.mjs';
import {renderPrintArtworkView, renderArtwork} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';

const raw = buffer => sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true});
const png = color => sharp({create:{width:32,height:32,channels:4,background:color}}).png().toBuffer();
function count(image,predicate,region=[0,0,image.info.width,image.info.height]) {
  let result=0;
  for(let y=region[1];y<region[3];y++)for(let x=region[0];x<region[2];x++){
    const offset=(y*image.info.width+x)*4;
    if(predicate(...image.data.subarray(offset,offset+4)))result++;
  }
  return result;
}
async function fixture(t) {
  const directory=await mkdtemp(path.join(os.tmpdir(),'native-panels-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const paths=new Map();
  for(const [id,color] of Object.entries({main:'#00ff00',pocket:'#00ffff',slot:'#ff00ff'})) {
    const file=path.join(directory,`${id}.png`);await writeFile(file,await png(color));paths.set(id,file);
  }
  return {assetById:async id=>paths.has(id)?{path:paths.get(id)}:null};
}
const magenta=(r,g,b,a)=>r>100&&b>100&&r>g*1.7&&b>g*1.7&&a>100;

test('backpack projects both physical panels into one native view and slots stay on selected pocket',async t=>{
  const store=await fixture(t);
  const type=createProductType('backpack','backpack-type','Backpack');
  const product=createCatalogProduct(type,{id:'design',title:'Main',imageUrl:'/assets/main'},{id:'backpack'});
  product.exportWidth=600;product.exportHeight=600;
  product.catalog.selectedSurfaceId='front-pocket';
  for(const layout of product.catalog.layouts){layout.layers=[{id:layout.surfaceId,type:'image',src:layout.surfaceId==='main-panel'?'/assets/main':'/assets/pocket',visible:true,x:.1,y:.1,width:.8,height:.8,rotation:0}];}
  const template={product,slots:[{id:'photo',label:'Photo',type:'image',required:false,x:.4,y:.3,width:.2,height:.4,fit:'cover'}]};
  const values={photo:{type:'image',assetId:'slot'}};
  const original=structuredClone(product);
  const main=await renderPrintArtworkView(store,template,values,'front','main-panel');
  const pocket=await renderPrintArtworkView(store,template,values,'front','front-pocket');
  const mainPixels=await raw(main),pocketPixels=await raw(pocket);
  assert.deepEqual([mainPixels.info.width,mainPixels.info.height],[545,600]);
  assert.deepEqual([pocketPixels.info.width,pocketPixels.info.height],[600,330]);
  assert.equal(count(mainPixels,magenta),0);assert.ok(count(pocketPixels,magenta)>5000);
  const native=await renderArtwork(store,template,values),nativePixels=await raw(native);
  assert.deepEqual([nativePixels.info.width,nativePixels.info.height],[600,600],'same-view panels share the native product silhouette');
  const reference=await renderNativeSnapshotView(product,'front',[
    {surface:resolvePrintSurface(product.catalog,'front','main-panel'),artwork:main},
    {surface:resolvePrintSurface(product.catalog,'front','front-pocket'),artwork:pocket},
  ]);
  assert.deepEqual(nativePixels.data,(await raw(reference)).data,'physical canvases map to their own trapezoid/quad before one optical and coverage pass');
  assert.ok(count(nativePixels,(r,g,b)=>g>r*1.5&&g>b*1.5,[180,186,420,348])>3000,'main artwork remains on main panel');
  assert.ok(count(nativePixels,(r,g,b)=>g>r*1.5&&b>r*1.5,[180,402,420,504])>3000,'pocket artwork remains on pocket panel');
  assert.ok(count(nativePixels,magenta,[180,402,420,504])>300,'selected slot appears on pocket');
  assert.equal(count(nativePixels,magenta,[0,0,600,395]),0,'slot is not duplicated onto main panel');
  assert.deepEqual(product,original,'snapshot rendering does not mutate catalog or assets');
});

test('calendar native snapshot selects frozen month, preserves year/generated layers and uses dark-variant autoContrast',async t=>{
  const store=await fixture(t);
  const type=createProductType('calendar','calendar-type','Calendar');type.calendarYear=2032;
  const product=createCatalogProduct(type,{id:'design',title:'Calendar',imageUrl:'/assets/main'},{id:'calendar'});
  product.exportWidth=600;product.exportHeight=600;product.catalog.selectedSurfaceId='month-02';
  const variant=product.catalog.variants.find(v=>v.colorId===product.catalog.selectedColorId&&v.sizeId===product.catalog.selectedSizeId);variant.colorHex='#172231';product.color=variant.colorHex;
  const template={product,slots:[]},original=structuredClone(template);
  const month=resolvePrintSurface(product.catalog,'front','month-02');
  const layout=product.catalog.layouts.find(item=>item.surfaceId===month.id);
  assert.ok(layout.layers.some(layer=>layer.id==='calendar-date-29'),'2032 leap-day survives generated date stack');
  assert.ok(layout.layers.some(layer=>layer.text==='THÁNG 2 · 2032'));
  const flat=await renderPrintArtworkView(store,template,{},'front',month.id),flatPixels=await raw(flat);
  assert.deepEqual([flatPixels.info.width,flatPixels.info.height],[424,600]);
  assert.ok(count(flatPixels,(r,g,b,a)=>r>200&&g>200&&b>200&&a>150,[0,340,424,600])>500,'autoContrast renders bright calendar type on dark variant');
  const native=await renderArtwork(store,template,{});
  assert.deepEqual((await raw(native)).data,(await raw(await renderNativeSnapshotView(product,'front',[{surface:month,artwork:flat}]))).data,'only explicitly selected month reaches native page');
  assert.deepEqual(template,original,'year, selection and generated/personal layers remain immutable');
  product.catalog.selectedSurfaceId='cover';
  const cover=await renderArtwork(store,template,{});
  assert.notDeepEqual((await raw(native)).data,(await raw(cover)).data,'cover and selected month have distinct actual PNG pixels');
  assert.equal((await sharp(native).metadata()).width,600,'thirteen pages are not concatenated into a snapshot');
});

test('five complex kinds render real native PNG contours and new occlusions preserve backpack zipper',async t=>{
  const store=await fixture(t);
  for(const kind of ['backpack','socks','calendar','bucket-hat','pet-bowl']) {
    const product=createCatalogProduct(createProductType(kind,`${kind}-type`,kind),{id:'design',title:'Design',imageUrl:'/assets/main'},{id:kind});
    product.exportWidth=600;product.exportHeight=600;
    const output=await renderArtwork(store,{product,slots:[]},{}),pixels=await raw(output);
    assert.equal(pixels.info.height,600);assert.ok(count(pixels,(r,g,b)=>g>r*1.5&&g>b*1.5)>300,`${kind}: design reaches native contour`);
    const corner=[...pixels.data.subarray(0,3)];assert.deepEqual(corner,[232,230,226],`${kind}: source background remains independent`);
  }
  const product={kind:'backpack',color:'#ffffff',exportWidth:600,exportHeight:600};
  const allQuad=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
  const surface={kind:'flat',quad:allQuad};
  const ink=await raw(await renderNativeSnapshotView(product,'front',[{surface,artwork:await png('#ff00ff')}]));
  const blank=await raw(await renderNativeSnapshotView(product,'front',[]));
  for(const [x,y] of [[300,150],[300,380],[155,408]]) {
    const offset=(y*600+x)*4;
    assert.deepEqual(ink.data.subarray(offset,offset+4),blank.data.subarray(offset,offset+4),'zipper/closure occlusion restores photographed blank product');
  }
});
