import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-customize-sync-'));
  const app=await startServer({dataDir:dir});
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();
  const artwork=await app.store.saveAsset({name:'design.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
  const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:artwork.url},{id:'product'});
  product.slots=[{id:'name',label:'Name',type:'text',required:false,maxLength:30,fontSize:20,x:.1,y:.1,width:.3,height:.1}];
  await app.store.upsert('products',product);
  for(const id of ['a','b']) {
    await app.store.upsert('stores',{id,name:id,kind:'shopify',domain:`${id}.myshopify.com`});
    await app.store.setSecret('store',id,'disposable-shopify-test-token');
    await app.store.upsert('remoteMaps',{id:`${id}:product`,storeId:id,productId:product.id,remoteId:'gid://shopify/Product/123',status:'synced',catalogVariantIds:Object.fromEntries(product.catalog.variants.map((v,i)=>[v.id,`gid://shopify/ProductVariant/${100+i}`]))});
  }
  let synced=await completeProductSync(app.store,product,'a');synced=await completeProductSync(app.store,synced,'b');
  await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://storefront.example',secret:'disposable-admin-token-for-local-tests-only'}));
  const original=globalThis.fetch, calls=[];
  globalThis.fetch=async(input,options)=>{
    const u=new URL(String(input));
    if(u.hostname==='storefront.example') {
      const body=JSON.parse(options.body);
      if(u.pathname==='/api/customize/admin/activate-publication') {
        calls.push({kind:'activate',body});
        assert.equal(body.token,'a'.repeat(40));
        assert.equal(body.shopifyBinding.remoteProductId,'gid://shopify/Product/123');
        return Response.json({ok:true,version:1,shopifyBinding:body.shopifyBinding});
      }
      calls.push({kind:'publish',body});
      const token='a'.repeat(40);return Response.json({token,url:`https://storefront.example/customize/${token}`,registeredOrigins:body.storefrontOrigins,activationRequired:true,shopifyBinding:body.shopifyBinding});
    }
    if(u.hostname.endsWith('.myshopify.com')) {
      const body=JSON.parse(options.body);
      if(body.query.includes('PodStudioStorefrontOrigins')) {
        calls.push({kind:'origins',body});
        return Response.json({data:{shop:{myshopifyDomain:u.hostname,primaryDomain:{url:`https://${u.hostname.replace('.myshopify.com','.example')}`}}}});
      }
      calls.push({kind:'attach',body});
      return Response.json({data:{metafieldsSet:{metafields:[{id:'gid://shopify/Metafield/1'}],userErrors:[]}}});
    }
    return original(input,options);
  };
  t.after(()=>{globalThis.fetch=original;});
  const post=(route,body)=>fetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return {app,synced,post,calls};
}

test('unchanged and slot-only Customize saves retain synced listing proof and attach successfully',async t=>{
  const {app,synced,post,calls}=await fixture(t);
  let product=synced;
  for(const slots of [product.slots,[{...product.slots[0],label:'Tên người nhận',x:.2}]]) {
    const response=await post('/api/records/products',{...product,slots});
    assert.equal(response.status,200);product=await response.json();
    assert.equal(product.status,'synced');assert.equal(catalogSyncFingerprint(product),catalogSyncFingerprint(synced));
    for(const store of ['a','b']) {
      const attached=await post(`/api/stores/${store}/customize`,{productId:product.id});
      assert.equal(attached.status,200,await attached.clone().text());
    }
  }
  assert.equal(calls.filter(c=>c.kind==='publish').length,4);
  assert.equal(calls.filter(c=>c.kind==='origins').length,4);
  assert.equal(calls.filter(c=>c.kind==='attach').length,4);
  assert.equal(calls.filter(c=>c.kind==='activate').length,4);
  assert.deepEqual(calls.map(c=>c.kind),Array(4).fill(['origins','publish','attach','activate']).flat());
  assert.deepEqual(calls.findLast(c=>c.kind==='publish').body.product.slots,product.slots);
  const mapping=await app.store.get('remoteMaps','a:product');assert.equal(mapping.localProductFingerprint,catalogSyncFingerprint(product));
  const stale=await post('/api/records/products',synced);assert.equal(stale.status,409,'slot saves still use revision CAS');
});

test('Customize slots cannot preserve sync when any listing content changes or status is forged',async t=>{
  const {app,synced,post,calls}=await fixture(t);
  const changed={...synced,title:'Listing changed',slots:[{...synced.slots[0],label:'Changed slot'}]};
  const saved=await (await post('/api/records/products',changed)).json();assert.equal(saved.status,'draft');
  assert.equal((await post('/api/stores/a/customize',{productId:saved.id})).status,409);assert.equal(calls.length,0);
  const forged=await (await post('/api/records/products',{...saved,status:'synced'})).json();assert.equal(forged.status,'draft');
  assert.equal((await app.store.get('products',saved.id)).status,'draft');
});
