import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import ts from 'typescript';
import initSqlJs from 'sql.js';
import {createRequire} from 'node:module';
import {createCloudStorage} from '../server/cloud-storage.mjs';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createStorefrontHandler,publishRemoteTemplate} from '../server/storefront.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
async function fixture(t,cloud=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'round47-bridge-')),local=await createStorage({dataDir:path.join(root,'local')}),remote=cloud?await cloudStore(t):await createStorage({dataDir:path.join(root,'remote')}),payloads=[];
 let handler=createStorefrontHandler({store:remote,publicBaseUrl:'https://custom.example',adminToken:'round47-token'});
 const server=http.createServer(async(req,res)=>{const chunks=[];req.on('data',chunk=>chunks.push(chunk));req.on('end',()=>payloads.push(Buffer.concat(chunks)));try{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();}catch(error){res.writeHead(error.status||500,{'content-type':'application/json'}).end(JSON.stringify({error:error.message}));}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await local.close();await remote.close();await fs.rm(root,{recursive:true,force:true});});
 return {root,local,remote,payloads,restart(){handler=createStorefrontHandler({store:remote,publicBaseUrl:'https://custom.example',adminToken:'round47-token'});},connection:{origin:`http://127.0.0.1:${server.address().port}`,token:'round47-token'}};
}
async function noise(width,height){const raw=Buffer.alloc(width*height*4);let state=17;for(let i=0;i<raw.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;raw[i]=state&255;}return sharp(raw,{raw:{width,height,channels:4}}).png().toBuffer();}
function product(kind,url,id){const type=createProductType(kind,id+'-type');const p=createCatalogProduct(type,{id:'design',title:'Noise',imageUrl:url},{id});p.slots=[{id:'name',label:'Name',type:'text',required:false,x:.1,y:.1,width:.2,height:.1,fontSize:24,maxLength:100}];return p;}
for(const [kind,width,height] of [['tshirt',1400,1400],['mug',1100,1150]])test(`actual ${kind} publication serializes one owned artwork copy across top and catalog references and preserves source/restart`,async t=>{
 const f=await fixture(t),bytes=await noise(width,height),asset=await f.local.saveAsset({name:'source.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),p=product(kind,asset.url,kind);await f.local.upsert('products',p);
 if(kind==='mug'){p.backArtworkUrl=asset.url;p.backPlacement=p.placement;await f.local.upsert('products',p);}
 const original=structuredClone(p);let assetWrites=0;const save=f.remote.saveAsset;f.remote.saveAsset=async(...args)=>{assetWrites++;return save(...args);};const published=await publishRemoteTemplate(f.local,p,f.connection);assert.equal(published.mode,'remote');assert.deepEqual(p,original);
 const body=JSON.parse(f.payloads.at(-1)),payloadSize=f.payloads.at(-1).length;assert.equal(Object.keys(body.assets).length,1);assert.ok(payloadSize<18*1024*1024);assert.equal(body.product.artworkUrl,'/assets/catalog-0');if(kind==='mug')assert.equal(body.product.backArtworkUrl,body.product.artworkUrl);
 const encoded=Object.values(body.assets)[0].dataUrl;assert.ok(Buffer.byteLength(encoded)*(kind==='mug'?3:2)>18*1024*1024,'duplicated legacy payload exceeds actual bridge boundary');t.diagnostic(JSON.stringify({kind,pngBytes:bytes.length,payloadBytes:payloadSize,legacyDuplicatedImageBytes:Buffer.byteLength(encoded)*(kind==='mug'?3:2)}));
 const template=(await f.remote.list('customizations')).find(row=>row.kind==='template'),imported=template.template.product;assert.equal(imported.artworkUrl,imported.catalog.layouts[0].artworkUrl);if(kind==='mug')assert.equal(imported.backArtworkUrl,imported.artworkUrl);
 assert.equal(assetWrites,1);assert.equal(template.importOwnership.ownedAssetIds.length,1);assert.equal(new Set(template.importOwnership.ownedAssetIds).size,1);assert.deepEqual(await f.local.get('products',p.id),original);assert.deepEqual(await fs.readFile(asset.path),bytes);
 const reopened=await createStorage({dataDir:path.join(f.root,'remote')});try{assert.deepEqual(await reopened.get('customizations',template.id),template);const owned=await reopened.assetById(imported.artworkUrl.split('/').pop());assert.deepEqual(await sharp(await fs.readFile(owned.path)).raw().toBuffer(),await sharp(bytes).raw().toBuffer());}finally{await reopened.close();}
});
async function post(f,body){return fetch(f.connection.origin+'/api/customize/admin/import-publish',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+f.connection.token},body:JSON.stringify(body)});}
test('legacy reserved assets remain importable and modern forged, missing or ambiguous top references reject before any write',async t=>{
 const f=await fixture(t),bytes=await noise(8,8),dataUrl='data:image/png;base64,'+bytes.toString('base64');const p={id:'legacy',title:'Legacy',kind:'tshirt',color:'#ffffff',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},slots:[{id:'name',label:'Name',type:'text',required:false,x:.1,y:.1,width:.2,height:.1,fontSize:24,maxLength:100}]};
 const legacy={product:p,assets:{artwork:{name:'front.png',dataUrl},backArtwork:{name:'back.png',dataUrl}}};assert.equal((await post(f,legacy)).status,201);
 const template=(await f.remote.list('customizations')).find(row=>row.kind==='template');assert.ok(template.template.product.artworkUrl);assert.ok(template.template.product.backArtworkUrl);assert.equal(template.importOwnership.ownedAssetIds.length,2);
 const before=await f.remote.list('customizations'),epoch=f.remote.mutationVersion();let writes=0;for(const method of ['saveAsset','upsert','setSecret']){const fn=f.remote[method];f.remote[method]=async(...args)=>{writes++;return fn(...args);};}
 for(const reference of ['https://external.example/image.png','/assets/missing','/assets/catalog-1','/assets/catalog-0?unsafe','/assets/artwork',null,{},1]){const response=await post(f,{product:{...p,artworkUrl:reference},assets:{'catalog-0':{name:'front.png',dataUrl}}});assert.equal(response.status,400,await response.clone().text());assert.equal(writes,0);}
 for(const [field,legacyKey] of [['artworkUrl','artwork'],['backArtworkUrl','backArtwork']]){const response=await post(f,{product:{...p,[field]:'/assets/catalog-0'},assets:{'catalog-0':{name:'new.png',dataUrl},[legacyKey]:{name:'old.png',dataUrl}}});assert.equal(response.status,400);assert.equal(writes,0);}
 assert.deepEqual(await f.remote.list('customizations'),before);assert.equal(f.remote.mutationVersion(),epoch);
});
test('different exact source identities retain separate owned copies even when bytes match',async t=>{
 const f=await fixture(t),bytes=await noise(8,8),dataUrl='data:image/png;base64,'+bytes.toString('base64'),first=await f.local.saveAsset({name:'first.png',dataUrl}),second=await f.local.saveAsset({name:'second.png',dataUrl}),p=product('tshirt',first.url,'distinct');p.catalog.layouts[0].artworkUrl=second.url;
 const before=structuredClone(p);await publishRemoteTemplate(f.local,p,f.connection);assert.deepEqual(p,before);const body=JSON.parse(f.payloads.at(-1));assert.equal(Object.keys(body.assets).length,2);assert.notEqual(body.product.artworkUrl,body.product.catalog.layouts[0].artworkUrl);
 const template=(await f.remote.list('customizations')).find(row=>row.kind==='template');assert.equal(template.importOwnership.ownedAssetIds.length,2);assert.notEqual(template.template.product.artworkUrl,template.template.product.catalog.layouts[0].artworkUrl);
});
test('bridge dedup preserves predecode 12 MB and 40 M pixel rejection with no remote dispatch or mutation',async t=>{
 const f=await fixture(t);const wide=await sharp({create:{width:6400,height:6400,channels:4,background:'#ffffff'}}).png().toBuffer();
 for(const bytes of [wide,Buffer.alloc(12*1024*1024+1)]){const p=product('tshirt','data:image/png;base64,'+bytes.toString('base64'),'bounds');const before=structuredClone(p);await assert.rejects(publishRemoteTemplate(f.local,p,f.connection),error=>[400,413].includes(error.status));assert.deepEqual(p,before);assert.equal(f.payloads.length,0);assert.equal((await f.remote.list('customizations')).length,0);}
});
async function cloudStore(t){
 const require=createRequire(import.meta.url),SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')}),db=new SQL.Database();t.after(()=>db.close());
 for(const name of ['0001_storefront.sql','0002_asset_grant_expiry.sql','0003_snapshot_write_cancellations.sql','0004_customization_recovery_indexes.sql'])db.run(await fs.readFile(new URL('../deploy/cloudflare/migrations/'+name,import.meta.url),'utf8'));
 const source=await fs.readFile(new URL('../deploy/cloudflare/src/index.ts',import.meta.url),'utf8'),assets=await fs.readFile(new URL('../deploy/cloudflare/src/storage-assets.ts',import.meta.url),'utf8');
 const assetCode=ts.transpileModule(assets,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,assetHandler=Function('exports',assetCode+';return exports.handleAssetRequest;')({});
 const code=ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'),source.indexOf('export class PodStorefrontContainer')),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,handler=Function('env','handleAssetRequest',code+';return storageRequest;')({},assetHandler),objects=new Map();
 const env={POD_STORAGE_ENCRYPTION_KEY:'round47-storage-encryption-key-at-least32',DB:{prepare(sql){return {sql,args:[],bind(...args){this.args=args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v);return this;},async run(){db.run(this.sql,this.args);return {meta:{changes:db.getRowsModified()}};},async first(){const statement=db.prepare(this.sql);statement.bind(this.args);try{return statement.step()?statement.getAsObject():null;}finally{statement.free();}},async all(){const result=db.exec(this.sql,this.args)[0];return {results:(result?.values||[]).map(row=>Object.fromEntries(result.columns.map((name,i)=>[name,row[i]])))};}};},async batch(entries){db.run('BEGIN');try{const results=[];for(const entry of entries)results.push(await entry.run());db.run('COMMIT');return results;}catch(error){db.run('ROLLBACK');throw error;}}},ASSETS:{async put(key,value){if(objects.has(key))return null;objects.set(key,Buffer.from(value));return {key};},async get(key){const bytes=objects.get(key);return bytes?{body:bytes,size:bytes.length}:null;},async delete(key){objects.delete(key);}}};
 return createCloudStorage({fetchImpl:(url,init)=>handler(new Request(url,init),env)});
}
test('compiled D1/R2 adapter imports one shared modern owned asset and preserves it through handler restart',async t=>{
 const f=await fixture(t,true),bytes=await noise(8,8),asset=await f.local.saveAsset({name:'cloud-source.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),p=product('mug',asset.url,'cloud-product');p.backArtworkUrl=asset.url;p.backPlacement=p.placement;const published=await publishRemoteTemplate(f.local,p,f.connection);
 const template=(await f.remote.list('customizations')).find(row=>row.kind==='template');assert.equal(template.importOwnership.ownedAssetIds.length,1);assert.equal(template.template.product.artworkUrl,template.template.product.backArtworkUrl);assert.equal(template.template.product.artworkUrl,template.template.product.catalog.layouts[0].artworkUrl);
 f.restart();assert.equal((await fetch(f.connection.origin+'/api/customize/template/'+published.token)).status,200);assert.deepEqual(await f.remote.get('customizations',template.id),template);const owned=await f.remote.assetById(template.importOwnership.ownedAssetIds[0]);assert.deepEqual(owned.data,bytes);
});
test('failed shared-reference import rolls back exactly one owned asset without changing local product',async t=>{
 const f=await fixture(t),bytes=await noise(8,8),asset=await f.local.saveAsset({name:'rollback.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),p=product('mug',asset.url,'rollback-product');p.backArtworkUrl=asset.url;const original=structuredClone(p),created=[],deleted=[];
 const save=f.remote.saveAsset,remove=f.remote.deleteAsset,upsert=f.remote.upsert;f.remote.saveAsset=async(...args)=>{const result=await save(...args);created.push(result.id);return result;};f.remote.deleteAsset=async id=>{deleted.push(id);return remove(id);};f.remote.upsert=async(collection,record,...rest)=>{if(collection==='customizations'&&record.kind==='template')throw Object.assign(new Error('Injected template commit failure'),{status:503});return upsert(collection,record,...rest);};
 await assert.rejects(publishRemoteTemplate(f.local,p,f.connection),error=>error.status===502);assert.deepEqual(p,original);assert.equal(created.length,1);assert.deepEqual(deleted,created);assert.equal(await f.remote.assetById(created[0]),null);const remaining=await f.remote.list('customizations');assert.equal(remaining.length,1);assert.equal(remaining[0].kind,'bridge-import-attempt');assert.equal(remaining[0].state,'failed');assert.deepEqual(remaining[0].assetIds,created);assert.equal(remaining.filter(row=>row.kind==='template').length,0);
});
