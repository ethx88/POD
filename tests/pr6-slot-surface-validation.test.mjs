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

const textSlot={id:'name',type:'text',label:'Name',required:true,x:.1,y:.1,width:.5,height:.5,fontSize:24,color:'#111111',maxLength:80};
for(const [kind,selectedId] of [['backpack','front-pocket'],['calendar','month-06']]) test(`selected ${kind} panel controls text dimensions rather than the first front panel`,async t=>{
  const type=createProductType(kind);
  Object.assign(type.surfaces[0],{widthMm:100,heightMm:600});
  Object.assign(type.surfaces.find(surface=>surface.id===selectedId),{widthMm:600,heightMm:100});
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:'selected-panel'});
  product.catalog.selectedSurfaceId=selectedId;product.exportWidth=320;product.exportHeight=600;product.slots=[clone(textSlot)];
  const {store,post,token}=await fixture(t,product);const response=await post('/api/customize/snapshots',{token,variantId:'101',values:[{slotId:'name',value:'ABCDEFGHIJKLMNO'}]});
  assert.equal(response.status,201,await response.clone().text());const record=(await store.list('customizations')).find(record=>record.kind==='snapshot');
  assert.equal(record.template.product.catalog.selectedSurfaceId,selectedId);
  const {data,info}=await sharp(await renderPrintArtworkView(store,record.template,record.values,'front',selectedId)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,600);assert.equal(info.height,100);assert.ok(data.some((byte,index)=>index%4===3&&byte>0));
});
for(const [kind,selectedId] of [['backpack','front-pocket'],['calendar','month-06']]) test(`selected ${kind} safe area rejects a slot that fits the first front panel`,async t=>{
  const type=createProductType(kind);Object.assign(type.surfaces[0],{widthMm:600,heightMm:600});
  Object.assign(type.surfaces.find(surface=>surface.id===selectedId),{widthMm:100,heightMm:100,safeInsetMm:20});
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:'unsafe-selected-panel'});
  product.catalog.selectedSurfaceId=selectedId;product.slots=[{...textSlot,x:.1,y:.3,width:.2,height:.2}];
  const {store,post}=await fixture(t,product,{publish:false});const response=await post('/api/customize/publish',{productId:product.id});
  assert.equal(response.status,400);assert.match(await response.text(),/vùng in an toàn/);assert.equal((await store.list('customizations')).length,0);assert.equal(store.assetCount(),0);
});
test('selected pocket validation checks its override on every enabled size without using main geometry',async t=>{
  const type=createProductType('backpack');
  Object.assign(type.surfaces.find(surface=>surface.id==='main-panel'),{widthMm:600,heightMm:600});
  Object.assign(type.surfaces.find(surface=>surface.id==='front-pocket'),{widthMm:600,heightMm:600});
  type.sizes.push({...type.sizes[0],id:'small-pocket',name:'Small pocket',surfaceOverrides:{'front-pocket':{widthMm:100,heightMm:100}}});
  type.combinations.push(...type.colors.map(color=>({colorId:color.id,sizeId:'small-pocket',enabled:true})));
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:''},{id:'pocket-override'});
  product.catalog.selectedSurfaceId='front-pocket';product.slots=[{...textSlot,x:.04,y:.2,width:.2,height:.2}];
  const {store,post}=await fixture(t,product,{publish:false});let response=await post('/api/customize/publish',{productId:product.id});assert.equal(response.status,400);
  product.catalog.variants.filter(variant=>variant.sizeId==='small-pocket').forEach(variant=>{variant.enabled=false;});await store.upsert('products',product);
  response=await post('/api/customize/publish',{productId:product.id});assert.equal(response.status,201,await response.clone().text());
});
