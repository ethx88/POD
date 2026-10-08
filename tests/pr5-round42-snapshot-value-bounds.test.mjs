import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';
const marker='UNTRUSTED_VALUE_BOUND_PROBE';
async function fixture(t,limits={},slots){
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round42-snapshot-values-')),store=await createStorage({dataDir});let handler=createStorefrontHandler({store,snapshotLimits:limits});
 const server=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await store.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const product={id:'product',title:'Snapshot values',kind:'tshirt',color:'#ffffff',price:20,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:320,exportHeight:320,slots:[
  {id:'name',label:'Name',type:'text',required:true,x:.1,y:.1,width:.5,height:.2,fontSize:14,maxLength:100},
  {id:'optional',label:'Optional text',type:'text',required:false,x:.1,y:.3,width:.5,height:.2,fontSize:14,maxLength:100},
  {id:'photo',label:'Photo',type:'image',required:false,x:.1,y:.5,width:.5,height:.2,fit:'contain'},
 ]};if(slots)product.slots=slots;await store.upsert('products',product);
 const base=`http://127.0.0.1:${server.address().port}`,post=(route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const publication=await post('/api/customize/publish',{productId:product.id});assert.equal(publication.status,201,await publication.clone().text());const published=await publication.json();
 return {store,base,post,token:published.token,restart(){handler=createStorefrontHandler({store,snapshotLimits:limits});}};
}
function nested(depth){let value={marker};for(let i=0;i<depth;i++)value={nested:value};return value;}
test('public malformed values are rejected before payload hashing, snapshot asset/secret writes or rendering allocations',async t=>{
 const f=await fixture(t);const original=crypto.createHash,hashed=[];crypto.createHash=function(...args){const hash=original.apply(this,args),update=hash.update;hash.update=function(value,...rest){if(typeof value==='string'&&value.includes(marker))hashed.push(value.length);return update.call(this,value,...rest);};return hash;};t.after(()=>crypto.createHash=original);
 const save=f.store.saveAsset,setSecret=f.store.setSecret,upsert=f.store.upsert;let writes=0;
 f.store.saveAsset=async(...args)=>{writes++;return save(...args);};f.store.setSecret=async(...args)=>{writes++;return setSecret(...args);};f.store.upsert=async(...args)=>{writes++;return upsert(...args);};
 const cases=[Array.from({length:4},(_,index)=>({slotId:`${marker}-${index}`,value:'An'})),Array.from({length:101},(_,index)=>({slotId:`${marker}-${index}`,value:'An'})),{[marker]:nested(1024)},[{slotId:'name',value:nested(1024)}],[{slotId:'photo',dataUrl:nested(1024)}],[{slotId:'name',value:'An',extra:nested(1024)}],[{slotId:marker,value:'An'}],[{slotId:'name',value:marker},{slotId:'name',value:marker}],[{slotId:'name',value:marker.repeat(5)}],[{slotId:marker.repeat(1000),value:'An'}]];
 for(const values of cases){hashed.length=0;const response=await f.post('/api/customize/snapshots',{token:f.token,attemptId:'11111111-1111-4111-8111-111111111111',values});assert.equal(response.status,400,await response.clone().text());assert.deepEqual(hashed,[],'untrusted recursive/irrelevant values must not reach canonical payload hashing');assert.equal(writes,0);}
 assert.equal((await f.store.list('customizations')).filter(row=>row.kind==='snapshot').length,0);
});
test('public shallow entry shape rejects nested or nonstring scalar variants even without attemptId and preserves optional omitted values',async t=>{
 const f=await fixture(t);for(const item of [[],null,{slotId:'name',value:1},{slotId:'optional',value:false},{slotId:'optional',value:null},{slotId:'photo',dataUrl:1},{slotId:'photo',value:'unexpected'},{slotId:'name',dataUrl:'unexpected'},{slotId:'name',value:'An',dataUrl:'unexpected'},{slotId:'name',value:'An',extra:'unexpected'}]){const response=await f.post('/api/customize/snapshots',{token:f.token,values:item?.slotId==='name'?[item]:[{slotId:'name',value:'An'},item]});assert.equal(response.status,400);}
 const response=await f.post('/api/customize/snapshots',{token:f.token,values:[{slotId:'name',value:'An'},{slotId:'optional'},{slotId:'photo'}]});assert.equal(response.status,201,await response.clone().text());
});
test('completed public replay retains exact whitespace and ordering identity, restart, image bytes and rate limits',async t=>{
 const f=await fixture(t,{perClient:2,perTemplate:4});const image=await sharp({create:{width:8,height:8,channels:4,background:'#ff0000'}}).png().toBuffer(),dataUrl=`data:image/png;base64,${image.toString('base64')}`;
 const values=[{slotId:'name',value:' '.repeat(16384)+'An'+' '.repeat(16384)},{slotId:'photo',dataUrl:dataUrl.replace(';base64,',';base64, \n')},{slotId:'optional',value:'   '}],attemptId='22222222-2222-4222-8222-222222222222';const first=await f.post('/api/customize/snapshots',{token:f.token,attemptId,values});assert.equal(first.status,201,await first.clone().text());const result=await first.json();const records=(await f.store.list('customizations')).filter(row=>row.kind==='snapshot');assert.equal(records.length,1);assert.equal(records[0].values.name.value,'An');const photo=await f.store.assetById(records[0].values.photo.assetId);assert.deepEqual(await fs.readFile(photo.path),image);
 const replay=await f.post('/api/customize/snapshots',{token:f.token,attemptId,values:[...values].reverse()});assert.equal(replay.status,201);assert.equal((await replay.json()).customizationToken,result.customizationToken);
 const different=await f.post('/api/customize/snapshots',{token:f.token,attemptId,values:values.map(item=>item.slotId==='name'?{...item,value:'An'}:item)});assert.equal(different.status,409,'raw whitespace remains part of the historical payload identity');
 const limited=await f.post('/api/customize/snapshots',{token:f.token,attemptId,values});assert.equal(limited.status,429);f.restart();const restarted=await f.post('/api/customize/snapshots',{token:f.token,attemptId,values});assert.equal(restarted.status,201);assert.equal((await restarted.json()).customizationToken,result.customizationToken);assert.deepEqual((await f.store.list('customizations')).filter(row=>row.kind==='snapshot'),records);
});
test('actual one-hundred-slot boundary remains valid while an extra entry is rejected before creating another snapshot',async t=>{
 const slots=Array.from({length:100},(_,index)=>({id:`slot-${index}`,label:`Optional ${index}`,type:'text',required:false,x:.1,y:.1,width:.5,height:.2,fontSize:14,maxLength:100})),f=await fixture(t,{},slots),values=slots.map(slot=>({slotId:slot.id}));
 const valid=await f.post('/api/customize/snapshots',{token:f.token,attemptId:'33333333-3333-4333-8333-333333333333',values});assert.equal(valid.status,201,await valid.clone().text());const before=await f.store.list('customizations');
 const invalid=await f.post('/api/customize/snapshots',{token:f.token,attemptId:'44444444-4444-4444-8444-444444444444',values:[...values,{slotId:'extra',value:'An'}]});assert.equal(invalid.status,400);assert.deepEqual(await f.store.list('customizations'),before);
});
