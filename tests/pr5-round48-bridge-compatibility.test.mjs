import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createStorefrontHandler,publishRemoteTemplate} from '../server/storefront.mjs';
import {createProductType,createCatalogProduct} from '../shared/catalog.mjs';
const legacyRevision='db175330740d80ca7706dcc76fe32f451c3d7e60';
async function fixture(t,legacy=true,capability){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round48-compat-')),local=await createStorage({dataDir:path.join(dir,'local')}),store=await createStorage({dataDir:path.join(dir,'remote')}),requests=[];let factory=createStorefrontHandler;
 if(legacy){const original=new URL('../server/storefront.mjs',import.meta.url),require=createRequire(import.meta.url);let source=execFileSync('git',['show',legacyRevision+':server/storefront.mjs'],{cwd:path.dirname(path.dirname(fileURLToPath(original))),encoding:'utf8'});source=source.replace(/from '(\.[^']+)'/g,(_,relative)=>`from '${new URL(relative,original).href}'`).replace("from 'sharp'",`from '${pathToFileURL(require.resolve('sharp')).href}'`).replace(/new URL\('(\.[^']+)', import.meta.url\)/g,(_,relative)=>`new URL('${new URL(relative,original).href}')`);const file=path.join(dir,'legacy.mjs');await fs.writeFile(file,source);factory=(await import(pathToFileURL(file))).createStorefrontHandler;}
 const handler=factory({store,publicBaseUrl:'https://custom.example',adminToken:'compat-token'});const server=http.createServer(async(req,res)=>{requests.push({method:req.method,path:req.url});if(capability&&req.url==='/api/customize/admin/bridge-capabilities'){res.writeHead(capability.status,{'content-type':'application/json'}).end(JSON.stringify(capability.body));return;}try{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();}catch(error){res.writeHead(error.status||500,{'content-type':'application/json'}).end(JSON.stringify({error:error.message}));}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await local.close();await store.close();await fs.rm(dir,{recursive:true,force:true});});return {dir,local,store,requests,remote:{origin:`http://127.0.0.1:${server.address().port}`,token:'compat-token'}};
}
async function artwork(width=8,height=8){const raw=Buffer.alloc(width*height*4);let state=19;for(let i=0;i<raw.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;raw[i]=state&255;}return sharp(raw,{raw:{width,height,channels:4}}).png().toBuffer();}
async function product(f,kind='tshirt',bytes){bytes??=await artwork();const asset=await f.local.saveAsset({name:'original.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')}),p=createCatalogProduct(createProductType(kind,'type'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});p.slots=[{id:'name',label:'Name',type:'text',required:false,x:.1,y:.1,width:.2,height:.1,fontSize:24,maxLength:100}];if(kind==='mug'){p.backArtworkUrl=asset.url;p.backPlacement=p.placement;}return {p,asset,bytes};}
test('actual previous deployed handler accepts a bounded legacy-compatible publication without changing local source or historical records',async t=>{
 const f=await fixture(t),{p,asset,bytes}=await product(f),before=structuredClone(p);await f.local.upsert('products',p);const history={id:'history',kind:'template',template:{product:{id:'old',title:'Old'}},createdAt:'old'};await f.store.upsert('customizations',history);
 const published=await publishRemoteTemplate(f.local,p,f.remote);assert.equal(published.mode,'remote');assert.deepEqual(p,before);assert.deepEqual(await f.local.get('products',p.id),before);assert.deepEqual(await fs.readFile(asset.path),bytes);assert.deepEqual(await f.store.get('customizations',history.id),history);assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
 const imported=(await f.store.list('customizations')).find(r=>r.kind==='template'&&r.id!==history.id);const owned=await f.store.assetById(imported.template.product.artworkUrl.split('/').pop());assert.deepEqual(await sharp(await fs.readFile(owned.path)).raw().toBuffer(),await sharp(bytes).raw().toBuffer());
});
test('old handler large duplicate payload requires backend upgrade before any publication POST or writes',async t=>{
 const f=await fixture(t),small=await product(f),active=await publishRemoteTemplate(f.local,small.p,f.remote),history=await f.store.list('customizations');f.requests.length=0;const {p}=await product(f,'mug',await artwork(1100,1150)),before=structuredClone(p),epoch=f.store.mutationVersion();await assert.rejects(publishRemoteTemplate(f.local,p,f.remote),error=>error.status===426&&/nâng cấp/i.test(error.message));assert.deepEqual(p,before);assert.equal(f.requests.filter(r=>r.method==='POST').length,0);assert.equal(f.store.mutationVersion(),epoch);assert.deepEqual(await f.store.list('customizations'),history);assert.equal((await fetch(f.remote.origin+'/api/customize/template/'+active.token)).status,200);assert.deepEqual(await fs.readFile(small.asset.path),small.bytes);
});
test('authenticated modern capability route is read-only and publication retains one owned artwork copy',async t=>{
 const f=await fixture(t,false),epoch=f.store.mutationVersion(),url=f.remote.origin+'/api/customize/admin/bridge-capabilities';assert.equal((await fetch(url)).status,403);assert.equal((await fetch(url,{headers:{authorization:'Bearer wrong'}})).status,403);const response=await fetch(url,{headers:{authorization:'Bearer '+f.remote.token}});assert.equal(response.status,200);assert.deepEqual(await response.json(),{version:2,topArtworkReferences:true});assert.equal(f.store.mutationVersion(),epoch);
 const {p}=await product(f,'mug',await artwork(1100,1150));await publishRemoteTemplate(f.local,p,f.remote);const template=(await f.store.list('customizations')).find(r=>r.kind==='template');assert.equal(template.importOwnership.ownedAssetIds.length,1);assert.equal(template.template.product.artworkUrl,template.template.product.backArtworkUrl);assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
});
test('only definitive missing capability statuses permit bounded legacy payload; auth, outage and malformed capabilities never dispatch POST',async t=>{
 for(const capability of [{status:401,body:{error:'Unauthorized'}},{status:503,body:{error:'Outage'}},{status:200,body:{}},{status:200,body:{version:1,topArtworkReferences:true}},{status:200,body:{version:2,topArtworkReferences:true,extra:1}},{status:200,body:null}]){const f=await fixture(t,false,capability),{p}=await product(f);await assert.rejects(publishRemoteTemplate(f.local,p,f.remote),error=>[401,502].includes(error.status));assert.equal(f.requests.filter(r=>r.method==='POST').length,0);assert.deepEqual(await f.store.list('customizations'),[]);}
 const f=await fixture(t,false,{status:405,body:{error:'Method not allowed'}}),{p}=await product(f);await publishRemoteTemplate(f.local,p,f.remote);assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
});
test('capability transport failure fails closed, and publication lost acknowledgement never retries or falls back',async t=>{
 const f=await fixture(t,false),{p}=await product(f),original=globalThis.fetch;let calls=[];try{
 globalThis.fetch=async(url,options)=>{calls.push({url:String(url),method:options.method});throw new Error('Injected connection timeout');};await assert.rejects(publishRemoteTemplate(f.local,p,f.remote),error=>error.status===502);assert.deepEqual(calls.map(call=>call.method),['GET']);
 calls=[];globalThis.fetch=async(url,options)=>{calls.push({url:String(url),method:options.method});return options.method==='GET'?Response.json(String(url).endsWith('/import-attempt-capabilities')?{version:1,idempotentImport:true}:{version:2,topArtworkReferences:true}):Response.json({error:'Injected lost publication acknowledgement'},{status:503});};await assert.rejects(publishRemoteTemplate(f.local,p,f.remote),error=>error.status===502);assert.deepEqual(calls.map(call=>call.method),['GET','GET','POST']);
 }finally{globalThis.fetch=original;}
});
