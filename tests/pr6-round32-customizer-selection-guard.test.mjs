import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer, completeProductSync, catalogSyncFingerprint} from '../server/index.mjs';
import {createProductType, createCatalogProduct, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-customize-sync-'));
  const app=await startServer({dataDir:dir});
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();
  const artwork=await app.store.saveAsset({name:'design.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
  const product=createCatalogProduct(createProductType('backpack'),{id:'design',title:'Design',imageUrl:artwork.url},{id:'product'});
  product.slots=[{id:'name',label:'Name',type:'text',required:false,maxLength:30,fontSize:20,x:.1,y:.1,width:.3,height:.1}];
  product.mockupIds=['approved'];
  await app.store.upsert('products',product);
  await app.store.upsert('mockups',{id:'approved',title:'Approved proof',createdAt:'2026-10-07T00:00:00.000Z',productId:product.id,status:'approved',imageUrl:artwork.url,
    templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone(product)}});
  for(const id of ['a','b']) {
    await app.store.upsert('stores',{id,name:id,kind:'shopify',domain:`${id}.myshopify.com`});
    await app.store.setSecret('store',id,'disposable-shopify-test-token');
    await app.store.upsert('remoteMaps',{id:`${id}:product`,storeId:id,productId:product.id,remoteId:'gid://shopify/Product/123',status:'synced',catalogVariantIds:Object.fromEntries(product.catalog.variants.map((v,i)=>[v.id,`gid://shopify/ProductVariant/${100+i}`]))});
  }
  let synced=await completeProductSync(app.store,product,'a');synced=await completeProductSync(app.store,synced,'b');
  await app.store.setSecret('settings','storefront',JSON.stringify({url:'https://storefront.example',secret:'disposable-admin-token-for-local-tests-only'}));
  const original=globalThis.fetch, calls=[];
  const templateId = '00000000-0000-4000-8000-000000000026';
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
      if(u.pathname==='/api/customize/admin/abandon-publication') {
        assert.equal(options.headers.authorization, 'Bearer disposable-admin-token-for-local-tests-only');
        assert.equal(body.templateId, templateId);
        assert.equal(body.token, 'a'.repeat(40));
        assert.equal(body.shopifyBinding.remoteProductId, 'gid://shopify/Product/123');
        assert.ok(['a', 'b'].includes(body.shopifyBinding.storeId));
        calls.push({kind:'abandon',body});
        return Response.json({ok:true,discarded:true,templateId});
      }
      calls.push({kind:'publish',body});
      const token='a'.repeat(40);return Response.json({templateId,token,url:`https://storefront.example/customize/${token}`,registeredOrigins:body.storefrontOrigins,activationRequired:true,shopifyBinding:body.shopifyBinding});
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

for (const change of ['surface', 'slots']) test(`attachment aborts captured customizer ${change} after concurrent API save`,async t=>{
 const {app,synced,post,calls}=await fixture(t);const intercepted=globalThis.fetch;let changed=false;
 globalThis.fetch=async(input,options)=>{const url=new URL(String(input));if(!changed&&url.hostname==='a.myshopify.com'&&JSON.parse(options.body).query.includes('PodStudioStorefrontOrigins')){changed=true;const next=structuredClone(synced);if(change==='surface')next.catalog.selectedSurfaceId=next.catalog.typeSnapshot.surfaces[1].id;else next.slots[0].label='Updated slot';const save=await post('/api/records/products',next);assert.equal(save.status,200);assert.equal((await save.json()).status,'synced');}return intercepted(input,options);};
 const response=await post('/api/stores/a/customize',{productId:synced.id});assert.equal(response.status,409,await response.clone().text());assert.equal(changed,true);assert.equal(calls.filter(c=>c.kind==='publish'||c.kind==='attach').length,0);
});
