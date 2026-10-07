import {createSnapshotMemoryStore} from './helpers/snapshot-memory-store.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import http from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {renderArtwork, renderPrintArtworkView, createStorefrontHandler} from '../server/storefront.mjs';
import {renderNativeSnapshotView} from '../server/native-snapshot.mjs';

const raw = buffer => sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject:true});
const transparent = () => sharp({create:{width:2,height:2,channels:4,background:'#00000000'}}).png().toBuffer();
const countInk = (image,start=0,end=image.info.width) => {
  let count=0;
  for(let y=0;y<image.info.height;y++)for(let x=start;x<end;x++)if(image.data[(y*image.info.width+x)*4+3]>0)count++;
  return count;
};
const makeProduct = kind => {
  const type=createProductType(kind,`${kind}-type`,kind);
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:`${kind}-product`});
  product.exportWidth=600;product.exportHeight=600;
  for(const layout of product.catalog.layouts){layout.artworkUrl='';layout.layers=[];}
  return product;
};
async function fixture(t) {
  const directory=await mkdtemp(path.join(os.tmpdir(),'wrap-slots-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  return createSnapshotMemoryStore({root:directory});
}

for(const type of ['text','image'])for(const position of ['straddling','right']) {
  test(`wrap ${type} slot ${position} survives both native projections exactly once on the shared physical canvas`,async t=>{
    const store=await fixture(t),product=makeProduct('mug');
    const slot={id:'personal',label:'Personal',type,required:false,x:position==='straddling'?.2:.65,y:.3,width:position==='straddling'?.6:.25,height:.3,fontSize:32,maxLength:60,color:'#ff00ff',fit:'cover'};
    const template={product,slots:[slot]};let values;
    if(type==='image') {
      const pixels=await sharp({create:{width:100,height:50,channels:4,background:{r:255,g:0,b:255,alpha:.625}}}).png().toBuffer();
      const image=await store.saveAsset({name:'slot.png',dataUrl:`data:image/png;base64,${pixels.toString('base64')}`});
      values={personal:{type:'image',assetId:image.id}};
    } else values={personal:{type:'text',value:position==='straddling'?'FULL CUSTOMER NAME':'RIGHT'}};
    const original=structuredClone(template);
    const front=await renderPrintArtworkView(store,template,values,'front'),back=await renderPrintArtworkView(store,template,values,'back');
    const frontPixels=await raw(front),backPixels=await raw(back);
    assert.deepEqual(frontPixels.data,backPixels.data,'both projections consume the complete same physical wrap pixels');
    assert.deepEqual([frontPixels.info.width,frontPixels.info.height],[600,259],'physical wrap aspect is preserved');
    const halfway=frontPixels.info.width/2;
    assert.ok(countInk(frontPixels,halfway)>100,'right-side slot extent exists in the actual print canvas');
    if(position==='straddling')assert.ok(countInk(frontPixels,0,halfway)>100,'default slot spans both halves with complete glyph/image extents');
    else assert.equal(countInk(frontPixels,0,halfway),0,'fully-right slot has no mirrored or repeated copy on the left');
    if(type==='image') {
      const alpha=[...frontPixels.data].filter((_,index)=>index%4===3);
      assert.equal(alpha.reduce((maximum,value)=>Math.max(maximum,value),0),159,'semi-transparent customer image is composed once, without doubled opacity');
      assert.equal(countInk(frontPixels),Math.round(slot.width*600)*Math.round(slot.height*259),'complete image extent is retained');
    }
    const native=await raw(await renderArtwork(store,template,values));
    assert.deepEqual([native.info.width,native.info.height],[1200,600]);
    for(const [view,left] of [['front',0],['back',600]]) {
      const actual=await sharp(native.data,{raw:{width:1200,height:600,channels:4}}).extract({left,top:0,width:600,height:600}).raw().toBuffer();
      const expected=await raw(await renderNativeSnapshotView(product,view,front));
      assert.deepEqual(actual,expected.data,`${view}: actual snapshot PNG equals a single native projection of the complete physical canvas`);
      const blank=await raw(await renderNativeSnapshotView(product,view,await transparent()));
      let changed=0;for(let offset=0;offset<actual.length;offset+=4)if(!actual.subarray(offset,offset+4).equals(blank.data.subarray(offset,offset+4)))changed++;
      if(position==='straddling'||view==='back')assert.ok(changed>30,`${view}: slot pixels reach the native preview`);
      else assert.equal(changed,0,'fully-right slot does not appear a second time in front projection');
    }
    assert.deepEqual(template,original,'snapshot rendering preserves authored template/layout/slot geometry');
  });
}

test('flat front/back slots remain singly owned and sole-back ownership remains unchanged',async t=>{
  const store=await fixture(t),product=makeProduct('tshirt');
  const template={product,slots:[{id:'name',label:'Name',type:'text',required:false,x:.2,y:.3,width:.6,height:.2,fontSize:32,maxLength:60,color:'#ff00ff'}]},values={name:{type:'text',value:'CUSTOMER'}};
  assert.ok(countInk(await raw(await renderPrintArtworkView(store,template,values,'front')))>100);
  assert.equal(countInk(await raw(await renderPrintArtworkView(store,template,values,'back'))),0);
  product.catalog.typeSnapshot.surfaces=product.catalog.typeSnapshot.surfaces.filter(surface=>surface.views.includes('back'));
  assert.equal(countInk(await raw(await renderPrintArtworkView(store,template,values,'front'))),0);
  assert.ok(countInk(await raw(await renderPrintArtworkView(store,template,values,'back')))>100);
});

test('creating corrected wrap snapshots never overwrites already saved preview bytes or tokens',async t=>{
  const store=await fixture(t),product=makeProduct('mug');
  product.slots=[{id:'name',label:'Name',type:'text',required:false,x:.2,y:.3,width:.6,height:.2,fontSize:32,maxLength:60,color:'#ff00ff'}];
  await store.upsert('products',product);
  const handler=createStorefrontHandler({store}),server=http.createServer((req,res)=>handler(req,res,new URL(req.url,`http://${req.headers.host}`)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=async(route,body)=>{const response=await fetch(`${base}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(response.status,201,await response.clone().text());return response.json();};
  const published=await post('/api/customize/publish',{productId:product.id});
  const snapshot=await post('/api/customize/snapshots',{token:published.token,values:[{slotId:'name',value:'ORIGINAL NAME'}]});
  const bytes=Buffer.from(await fetch(snapshot.previewUrl).then(response=>response.arrayBuffer()));
  const record=(await store.list('customizations')).find(record=>record.kind==='snapshot');
  const oldToken=snapshot.customizationToken,oldAsset=await store.assetById(record.previewAssetId);
  product.slots[0].x=.65;product.slots[0].width=.25;await store.upsert('products',product);
  const nextPublished=await post('/api/customize/publish',{productId:product.id});
  const next=await post('/api/customize/snapshots',{token:nextPublished.token,values:[{slotId:'name',value:'NEW'}]});
  assert.notEqual(next.customizationToken,oldToken);
  assert.deepEqual(await readFile(oldAsset.path),bytes,'old approved preview bytes remain untouched');
  assert.deepEqual(Buffer.from(await fetch(snapshot.previewUrl).then(response=>response.arrayBuffer())),bytes,'old grant still resolves the original image');
  const oldRecord=(await store.list('customizations')).find(saved=>saved.id===record.id);
  assert.equal(oldRecord.values.name.value,'ORIGINAL NAME');assert.equal(oldRecord.template.slots[0].x,.2);
});

test('snapshot fixture preserves permanent cancellation and bounded scoped owner recovery',async t=>{
  const store=await fixture(t),dataUrl=`data:image/png;base64,${(await transparent()).toString('base64')}`;
  const historical=await store.saveAsset({name:'history.png',dataUrl});
  const owners=[];
  for(let index=0;index<17;index++) {
    const asset=await store.saveAsset({name:`pending-${index}.png`,dataUrl});
    const writeId=asset.id;owners.push({writeId,asset});
    await store.cancelWrite(writeId,{scopeKey:'publication-a',assetIds:[asset.id]});
  }
  const unrelated=await store.saveAsset({name:'publication-b.png',dataUrl});
  await store.cancelWrite(unrelated.id,{scopeKey:'publication-b',assetIds:[unrelated.id]});
  await store.recoverCanceledAssets('publication-a');
  assert.equal(store.assetCount(),3,'one fair recovery pass removes at most 16 owned assets');
  await store.recoverCanceledAssets('publication-a');
  assert.equal(store.assetCount(),2);
  assert.ok(await store.assetById(unrelated.id),'another publication remains independently recoverable');
  assert.deepEqual(await readFile(historical.path),Buffer.from(dataUrl.split(',')[1],'base64'),'historical unowned bytes survive recovery');
  const {writeId,asset}=owners[0];
  await assert.rejects(store.saveAsset({id:asset.id,name:'late.png',dataUrl,writeId}),/canceled/);
  await assert.rejects(store.upsert('customizations',{id:'late',kind:'snapshot'},{writeId}),/canceled/);
  await assert.rejects(store.setSecret('storefront-snapshot','late','late',{writeId}),/canceled/);
  assert.equal(await store.get('customizations','late'),undefined);
  assert.equal(await store.getSecret('storefront-snapshot','late'),undefined);
  await store.recoverCanceledAssets('publication-b');assert.equal(store.assetCount(),1);
});
