import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {storefrontImportIdentity} from '../server/publication-recovery.mjs';
import {publishRemoteTemplate} from '../server/storefront.mjs';
import {storeCredentialIdentity} from '../server/shopify.mjs';
const gate=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
const remote={origin:'https://recovery.example.test',token:'disposable-storefront-token-at-least-32'};
async function fixture(t,{session=false,authMode='token'}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round59-store-'));let pause, corruptOldSecret=false, oldDecryptReads=0;
 const codec=session?{}:{encrypt:async value=>{if(pause&&value==='replacement-secret'){pause.entered.resolve();await pause.release.promise;}return Buffer.from(value);},decrypt:value=>{const decoded=Buffer.from(value).toString();if(decoded==='original-shopify-secret'){oldDecryptReads++;if(corruptOldSecret)throw new Error('Fixture old credential cannot decrypt');}return decoded;}};
 let app=await startServer({dataDir:dir,...codec});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const owner={id:'shop',name:'Recovery store',domain:'fixture.myshopify.com',authMode,...(authMode==='client_credentials'?{clientId:'original-client'}:{})},secret='original-shopify-secret';
 await app.store.upsert('stores',owner);await app.store.setSecret('store','shop',secret);
 await app.store.setSecret('settings','storefront',JSON.stringify({url:remote.origin,secret:remote.token}));
 const bytes=await sharp({create:{width:2,height:2,channels:4,background:'#345678'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'history.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});
 product.slots=[{id:'name',type:'text',label:'Name',required:false,x:.2,y:.2,width:.3,height:.1,fontSize:24,maxLength:100}];
 const mapping={id:'shop:product',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/1',catalogVariantIds:{[product.catalog.variants[0].id]:'gid://shopify/ProductVariant/1'}},history={id:'history',productId:'product',note:'Historical snapshot'};
 await app.store.upsert('products',product);await app.store.upsert('remoteMaps',mapping);await app.store.upsert('catalogBackups',history);
 const intent=(state='pending',extra={})=>({id:'bridge-import-intent-store',kind:'bridge-import-intent',state,productId:'product',shopifyBinding:{storeId:'shop',remoteProductId:mapping.remoteId},remoteIdentity:storefrontImportIdentity(remote),attachmentPhase:'attaching',...extra});
 return {get app(){return app;},owner,secret,product,mapping,history,asset,bytes,intent,
 pauseEncryption(){pause={entered:gate(),release:gate()};return pause;},
 corruptOldSecret(value=true){corruptOldSecret=value;oldDecryptReads=0;},get oldDecryptReads(){return oldDecryptReads;},
 request(body){return fetch(`http://127.0.0.1:${app.port}/api/records/stores`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});},
 async restart(){await app.close();app=await startServer({dataDir:dir,...codec});},
 async preserved(checkpoint,expectedOwner=owner,expectedSecret=secret){assert.deepEqual(await app.store.get('stores','shop'),expectedOwner);assert.deepEqual(await app.store.get('products','product'),product);assert.deepEqual(await app.store.get('remoteMaps',mapping.id),mapping);assert.deepEqual(await app.store.get('catalogBackups',history.id),history);assert.deepEqual(await app.store.get('customizations',checkpoint.id),checkpoint);assert.equal(await app.store.getSecret('store','shop'),expectedSecret);assert.deepEqual(await fs.readFile(asset.path),bytes);}
 };
}
test('actual store credential API rejects domain change with pending bound recovery',async t=>{
 const f=await fixture(t),intent=f.intent();await f.app.store.compareImportAttempt(intent);
 const response=await f.request({...f.owner,domain:'different.myshopify.com',secret:'replacement-secret'});assert.equal(response.status,409,await response.text());await f.preserved(intent);await f.restart();await f.preserved(intent);
});
for(const session of [false,true])for(const state of ['pending','known'])for(const field of ['domain','authMode','secret'])test(`store ${field} change retains ${state} owner, session=${session}`,async t=>{
 const f=await fixture(t,{session}),intent=f.intent(state);await f.app.store.compareImportAttempt(intent);
 const patch=field==='domain'?{domain:'different.myshopify.com'}:field==='authMode'?{authMode:'client_credentials',clientId:'replacement-client'}:{};
 const response=await f.request({...f.owner,...patch,secret:'replacement-secret'});assert.equal(response.status,409,await response.text());await f.preserved(intent);await f.restart();await f.preserved(intent,f.owner,session?null:f.secret);
});
for(const session of [false,true])test(`clientId and clearSecret retain known recovery owner, session=${session}`,async t=>{
 const f=await fixture(t,{session,authMode:'client_credentials'}),intent=f.intent('known');await f.app.store.compareImportAttempt(intent);
 assert.equal((await f.request({...f.owner,clientId:'replacement-client',secret:'replacement-secret'})).status,409);
 await assert.rejects(f.app.store.upsertCredential('stores',f.owner,{clearSecret:true,expectedRecord:f.owner}),{status:409});
 await f.preserved(intent);await f.restart();await f.preserved(intent,f.owner,session?null:f.secret);
});
for(const session of [false,true])test(`store name, status and same secret remain editable during recovery, session=${session}`,async t=>{
 const f=await fixture(t,{session}),intent=f.intent();await f.app.store.compareImportAttempt(intent);
 const version=f.app.store.mutationVersion(),named={...f.owner,name:'Renamed store'};
 assert.equal((await f.request(named)).status,200);
 assert.equal(f.app.store.mutationVersion(),version);
 assert.equal((await f.request({...named,secret:f.secret})).status,200);
 assert.equal(f.app.store.mutationVersion(),version+1);
 const status={connected:true,error:null};await f.app.store.updateCredentialStatus('stores','shop',storeCredentialIdentity(named),status);
 const current={...named,...status};await f.preserved(intent,current);await f.restart();await f.preserved(intent,current,session?null:f.secret);
});
for(const phase of ['active','reconciled'])test(`terminal publication allows store identity and secret changes, phase=${phase}`,async t=>{
 const f=await fixture(t),intent=f.intent(phase==='reconciled'?'reconciled':'known',{attachmentPhase:phase});await f.app.store.compareImportAttempt(intent);
 const response=await f.request({...f.owner,domain:'different.myshopify.com',secret:'replacement-secret'});assert.equal(response.status,200,await response.text());
 await f.restart();assert.equal((await f.app.store.get('stores','shop')).domain,'different.myshopify.com');assert.equal(await f.app.store.getSecret('store','shop'),'replacement-secret');assert.equal(await f.app.store.get('remoteMaps',f.mapping.id),null);
 assert.deepEqual(await f.app.store.get('products','product'),f.product);assert.deepEqual(await f.app.store.get('catalogBackups',f.history.id),f.history);assert.deepEqual(await f.app.store.get('customizations',intent.id),intent);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('credential encryption rechecks bound intent admitted during await',async t=>{
 const f=await fixture(t),pause=f.pauseEncryption(),request=f.request({...f.owner,secret:'replacement-secret'});await pause.entered.promise;
 const intent=f.intent('known');await f.app.store.compareImportAttempt(intent);pause.release.resolve();assert.equal((await request).status,409);await f.restart();await f.preserved(intent);
});
for(const field of ['domain','secret','clearSecret'])test(`store ${field} change before admission rejects stale publication with zero dispatch`,async t=>{
 const f=await fixture(t),entered=gate(),release=gate(),nativeFetch=globalThis.fetch,requests=[];
 globalThis.fetch=async(url,options)=>{if(!String(url).startsWith(remote.origin))return nativeFetch(url,options);requests.push(new URL(url).pathname);
  if(String(url).endsWith('/import-attempt-capabilities')){entered.resolve();await release.promise;return Response.json({version:1,idempotentImport:true});}
  if(String(url).endsWith('/bridge-capabilities'))return Response.json({version:2,topArtworkReferences:true});
  return Response.json({token:'abcdefghijklmnopqrstuvwxyz0123456789',url:remote.origin+'/customize/abcdefghijklmnopqrstuvwxyz0123456789'});
 };
 t.after(()=>{release.resolve();globalThis.fetch=nativeFetch;});
 const publication=publishRemoteTemplate(f.app.store,f.product,remote,{storeId:'shop'}),rejected=assert.rejects(publication,{status:409});await entered.promise;
 if(field==='clearSecret')await f.app.store.upsertCredential('stores',f.owner,{clearSecret:true,expectedRecord:f.owner});
 else assert.equal((await f.request({...f.owner,...(field==='domain'?{domain:'different.myshopify.com'}:{}),secret:'replacement-secret'})).status,200);
 release.resolve();await rejected;assert.equal(requests.filter(route=>route==='/api/customize/admin/import-publish').length,0);assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='bridge-import-intent').length,0);
 await f.restart();assert.equal((await f.app.store.list('customizations')).filter(record=>record.kind==='bridge-import-intent').length,0);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);assert.deepEqual(await f.app.store.get('catalogBackups',f.history.id),f.history);
});
test('store secret replacement repairs unreadable old credential without recovery',async t=>{
 const f=await fixture(t);f.corruptOldSecret();
 const response=await f.request({...f.owner,secret:'replacement-secret'});assert.equal(response.status,200,await response.text());assert.equal(f.oldDecryptReads,0);
 await f.restart();assert.equal(await f.app.store.getSecret('store','shop'),'replacement-secret');assert.deepEqual(await f.app.store.get('remoteMaps',f.mapping.id),f.mapping);assert.deepEqual(await f.app.store.get('catalogBackups',f.history.id),f.history);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
for(const state of ['pending','known'])test(`unreadable old store credential fails closed for ${state} recovery`,async t=>{
 const f=await fixture(t),intent=f.intent(state);await f.app.store.compareImportAttempt(intent);f.corruptOldSecret();
 const response=await f.request({...f.owner,secret:'replacement-secret'});assert.equal(response.status,409,await response.text());assert.equal(f.oldDecryptReads,1);
 f.corruptOldSecret(false);await f.preserved(intent);await f.restart();await f.preserved(intent);
});
test('store identity change with recovery rejects before unreadable credential decrypt',async t=>{
 const f=await fixture(t),intent=f.intent();await f.app.store.compareImportAttempt(intent);f.corruptOldSecret();
 const response=await f.request({...f.owner,domain:'different.myshopify.com',secret:'replacement-secret'});assert.equal(response.status,409,await response.text());assert.equal(f.oldDecryptReads,0);
 f.corruptOldSecret(false);await f.restart();await f.preserved(intent);
});
