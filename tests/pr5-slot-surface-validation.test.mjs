import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import sharp from 'sharp';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {createStorefrontHandler, renderPrintArtworkView} from '../server/storefront.mjs';

const ADMIN_TOKEN='slot-surface-fixture-admin-token-12345';
const clone=value=>value == null ? value : structuredClone(value);
const imageData='data:image/png;base64,'+(await sharp({create:{width:4,height:4,channels:4,background:'#00ffff'}}).png().toBuffer()).toString('base64');
function memoryStore() {
  const records=new Map(),secrets=new Map(),assets=new Map();
  return {
    async upsert(collection,record) {if(!records.has(collection))records.set(collection,new Map());records.get(collection).set(record.id,clone(record));},
    async get(collection,id) {return clone(records.get(collection)?.get(id));},
    async list(collection) {return clone([...records.get(collection)?.values()||[]]);},
    async getSecret(scope,id) {return secrets.get(`${scope}:${id}`);},
    async setSecret(scope,id,value) {secrets.set(`${scope}:${id}`,value);},
    async saveAsset({name,dataUrl}) {const id=`asset-${assets.size+1}`,asset={id,url:`/assets/${id}`,name,dataUrl,mimeType:'image/png'};assets.set(id,asset);return clone(asset);},
    async assetById(id) {return clone(assets.get(id));},
    assetCount() {return assets.size;},
  };
}
async function fixture(t,product,{publish=true}={}) {
  const store=memoryStore();await store.upsert('products',product);
  if(product.catalog) {
    await store.upsert('remoteMaps',{id:`store:${product.id}`,remoteId:'gid://shopify/Product/10',catalogVariantIds:Object.fromEntries(product.catalog.variants.map((variant,index)=>[variant.id,`gid://shopify/ProductVariant/${101+index}`]))});
  }
  const handler=createStorefrontHandler({store,adminToken:ADMIN_TOKEN});
  const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=async(pathname,body)=>fetch(`http://127.0.0.1:${server.address().port}${pathname}`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${ADMIN_TOKEN}`},body:JSON.stringify(body)});
  if(!publish) return {store,post};
  const published=await post('/api/customize/publish',{productId:product.id,...(product.catalog?{storeId:'store'}:{})});
  assert.equal(published.status,201,await published.clone().text());
  return {store,post,token:(await published.json()).token};
}
const slots=[{id:'photo',type:'image',label:'Photo',required:false,x:.7,y:.7,width:.1,height:.1,fit:'contain'},
  {id:'name',type:'text',label:'Name',required:true,x:.1,y:.1,width:.5,height:.5,fontSize:24,color:'#111111',maxLength:240}];
function catalog(kind,view,widthMm,heightMm) {
  const type=createProductType(kind);if(view==='back') type.surfaces=type.surfaces.filter(surface=>surface.views.includes('back'));
  const target=type.surfaces[0];const size=type.sizes[1]??type.sizes[0];
  size.surfaceOverrides={[target.id]:{widthMm,heightMm}};
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:`product-${kind}-${view}`});
  product.exportWidth=320;product.exportHeight=600;product.slots=clone(slots);
  const selected=product.catalog.variants.find(variant=>variant.colorId===product.catalog.selectedColorId&&variant.sizeId===size.id);
  return {product,variantId:String(101+product.catalog.variants.indexOf(selected)),view};
}
for(const [kind,view] of [['tshirt','front'],['tshirt','back'],['mug','front']]) test(`selected ${kind} ${view} surface accepts text that fits physical override despite stale export width`,async t=>{
  const config=catalog(kind,view,600,100);const {store,post,token}=await fixture(t,config.product);
  const response=await post('/api/customize/snapshots',{token,variantId:config.variantId,values:[{slotId:'name',value:'ABCDEFGHIJKLMNO'}]});
  assert.equal(response.status,201,await response.clone().text());
  const record=(await store.list('customizations')).find(record=>record.kind==='snapshot');
  assert.equal(record.template.product.catalog.selectedSizeId,config.product.catalog.typeSnapshot.sizes[1]?.id??config.product.catalog.typeSnapshot.sizes[0].id);
  const rendered=await renderPrintArtworkView(store,record.template,record.values,view);
  const metadata=await sharp(rendered).metadata();assert.equal(metadata.width,600);assert.equal(metadata.height,100);
  const {data}=await sharp(rendered).ensureAlpha().raw().toBuffer({resolveWithObject:true});assert.ok(data.some((byte,index)=>index%4===3&&byte>0),'accepted text produces visible ink');
});
test('selected narrow surface rejects overflow before persisting a customer image or snapshot',async t=>{
  const config=catalog('tshirt','front',100,600);const {store,post,token}=await fixture(t,config.product);
  const response=await post('/api/customize/snapshots',{token,variantId:config.variantId,values:[{slotId:'photo',dataUrl:imageData},{slotId:'name',value:'ABCDEFGHIJ'}]});
  assert.equal(response.status,400);assert.match(await response.text(),/không vừa khung/);
  assert.equal(store.assetCount(),0,'overflow is rejected before image assets are written');
  assert.equal((await store.list('customizations')).filter(record=>record.kind==='snapshot').length,0);
  const template=(await store.list('customizations')).find(record=>record.kind==='template').template;
  const selected=template.product.catalog.variants.find(variant=>variant.sizeId===template.product.catalog.typeSnapshot.sizes[1].id);
  template.product.catalog.selectedColorId=selected.colorId;template.product.catalog.selectedSizeId=selected.sizeId;
  await assert.rejects(()=>renderPrintArtworkView(store,template,{name:{type:'text',value:'ABCDEFGHIJ'}}),/không vừa khung/);
});
for(const dimensions of [[20,80],[5000,5000]]) test(`legacy validation follows unchanged renderer clamp ${dimensions.join('x')}`,async t=>{
  const product={id:'legacy',title:'Legacy',kind:'tshirt',color:'#ffffff',price:29,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:dimensions[0],exportHeight:dimensions[1],slots:clone(slots)};
  const {store,post,token}=await fixture(t,product);const oversized=dimensions[0]>2400;
  const value=oversized?'A'.repeat(100):'ALEXANDER';
  const response=await post('/api/customize/snapshots',{token,values:[{slotId:'photo',dataUrl:imageData},{slotId:'name',value}]});
  assert.equal(response.status,oversized?400:201,await response.clone().text());
  if(oversized) assert.equal(store.assetCount(),0,'clamped overflow is rejected before persisting an uploaded image');
  else {
    const record=(await store.list('customizations')).find(record=>record.kind==='snapshot');
    const metadata=await sharp(await renderPrintArtworkView(store,record.template,record.values)).metadata();assert.equal(metadata.width,320);assert.equal(metadata.height,320);
  }
});

for(const [name,kind,view,change] of [
  ['front safe inset','tshirt','front',type=>{}],
  ['sole-back safe inset','tshirt','back',type=>{}],
  ['wrap handle gap','mug','front',type=>{type.surfaces[0].handleGapMm=80;}],
  ['rotated physical bounds','tshirt','front',type=>{type.surfaces[0].widthMm=600;type.surfaces[0].heightMm=200;}],
]) test(`publication rejects slots outside ${name} before creating a template`,async t=>{
  const type=createProductType(kind);if(view==='back')type.surfaces=type.surfaces.filter(surface=>surface.views.includes('back'));change(type);
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:'unsafe-slots'});
  const slot={...slots[1],x:0,y:.2,width:.2,height:.2};
  if(kind==='mug')slot.x=.1;
  if(name==='rotated physical bounds')Object.assign(slot,{x:.4,y:.1,width:.2,height:.3,rotation:45});
  product.slots=[slot];const before=clone(product);const {store,post}=await fixture(t,product,{publish:false});
  const response=await post('/api/customize/publish',{productId:product.id});assert.equal(response.status,400);assert.match(await response.text(),/vùng in|an toàn/i);
  assert.equal((await store.list('customizations')).length,0);assert.equal(store.assetCount(),0);assert.deepEqual(await store.get('products',product.id),before);
  const imported=await post('/api/customize/admin/import-publish',{product,assets:{artwork:{name:'proof.png',dataUrl:imageData}}});
  assert.equal(imported.status,400);assert.match(await imported.text(),/vùng in|an toàn/i);
  assert.equal(store.assetCount(),0,'unsafe bridge slots are rejected before writing transferred assets');
  assert.equal((await store.list('customizations')).length,0);
});
test('publication checks nonselected enabled size safe margins but ignores disabled size variants',async t=>{
  const type=createProductType('tshirt');type.sizes[1].surfaceOverrides={front:{widthMm:100,heightMm:100}};
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:'size-slots'});product.slots=[{...slots[1],x:.04,y:.2,width:.2,height:.2}];
  const {store,post}=await fixture(t,product,{publish:false});
  let response=await post('/api/customize/publish',{productId:product.id});assert.equal(response.status,400);assert.equal((await store.list('customizations')).length,0);
  product.catalog.variants.filter(variant=>variant.sizeId===type.sizes[1].id).forEach(variant=>{variant.enabled=false;});await store.upsert('products',product);
  response=await post('/api/customize/publish',{productId:product.id});assert.equal(response.status,201,await response.clone().text());
});
test('safe rotated slot remains publishable without moving merchant geometry',async t=>{
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'safe-rotated'});
  product.slots=[{...slots[1],x:.4,y:.4,width:.2,height:.1,rotation:45}];const before=clone(product);
  const {store}=await fixture(t,product);assert.deepEqual(await store.get('products',product.id),before);
});

for(const [widthMm,heightMm,slot] of [
  [600,200,{x:.1,y:.3,width:.1,height:.4,rotation:90}],
  [200,600,{x:.3,y:.1,width:.4,height:.1,rotation:90}],
]) test(`physical ${widthMm}x${heightMm} rotation accepts a slot the square model rejects`,async t=>{
  const type=createProductType('tshirt');Object.assign(type.surfaces[0],{widthMm,heightMm});
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:'physical-rotation'});product.exportWidth=600;product.exportHeight=600;
  product.slots=[{...slots[0],...slot}];const before=clone(product);const {store,post,token}=await fixture(t,product);
  assert.deepEqual(await store.get('products',product.id),before);
  const response=await post('/api/customize/snapshots',{token,variantId:'101',values:[{slotId:'photo',dataUrl:imageData}]});
  assert.equal(response.status,201,await response.clone().text());
  const record=(await store.list('customizations')).find(record=>record.kind==='snapshot');
  const {data,info}=await sharp(await renderPrintArtworkView(store,record.template,record.values)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,widthMm);assert.equal(info.height,heightMm);assert.ok(data.some((byte,index)=>index%4===3&&byte>0));
});
test('legacy rotated bounds use clamped renderer aspect rather than a square',async t=>{
  const product={id:'legacy-rotation',title:'Legacy',kind:'tshirt',color:'#ffffff',price:29,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:600,exportHeight:100,slots:[{...slots[0],x:.1,y:.3,width:.1,height:.4,rotation:90}]};
  const {store,post,token}=await fixture(t,product);
  const response=await post('/api/customize/snapshots',{token,values:[{slotId:'photo',dataUrl:imageData}]});assert.equal(response.status,201,await response.clone().text());
  const record=(await store.list('customizations')).find(record=>record.kind==='snapshot');const metadata=await sharp(await renderPrintArtworkView(store,record.template,record.values)).metadata();
  assert.equal(metadata.width,600);assert.equal(metadata.height,320);
});
test('legacy rotation still rejects bounds outside its physical renderer aspect',async t=>{
  const product={id:'legacy-unsafe-rotation',title:'Legacy',kind:'tshirt',color:'#ffffff',price:29,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:600,slots:[{...slots[0],x:.4,y:.1,width:.2,height:.3,rotation:90}]};
  const {post,store}=await fixture(t,product,{publish:false});const response=await post('/api/customize/publish',{productId:product.id});
  assert.equal(response.status,400);assert.equal((await store.list('customizations')).length,0);
});
