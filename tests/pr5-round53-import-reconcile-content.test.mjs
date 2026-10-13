import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {createStorefrontHandler, publishRemoteTemplate} from '../server/storefront.mjs';
import {createCloudStorage} from '../server/cloud-storage.mjs';
import {reconcileRemoteImportAttempt} from '../server/storefront.mjs';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import ts from 'typescript';
const encrypt = value => Buffer.from(value), decrypt = value => Buffer.from(value).toString();
function gate() {let resolve; const promise = new Promise(done => resolve = done); return {promise, resolve};}
async function fixture(t, cloud = false) {
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'round52-import-'));
 let local = await createStorage({dataDir: path.join(dir, 'local'), encrypt, decrypt});
 const factory = cloud ? await cloudStoreFactory(t) : () => createStorage({dataDir: path.join(dir, 'remote'), encrypt, decrypt});
 let store = await factory(), token = 'round52-authenticated-import-secret';
 let handler = createStorefrontHandler({store, adminToken: token}), dropAck = false, legacy = false, rejectImport = false, dropReconcileAck = false;
 const requests = [], payloads = [];
 const server = http.createServer(async (req, res) => {
  requests.push({url: req.url, method: req.method});
  if (legacy && req.url === '/api/customize/admin/import-attempt-capabilities') return res.writeHead(404).end('{}');
  if (dropReconcileAck && req.url === '/api/customize/admin/reconcile-import-attempt') res.end = () => {res.destroy(); return res;};
  if (rejectImport && req.method === 'POST' && req.url === '/api/customize/admin/import-publish') {const chunks=[]; req.on('data', chunk=>chunks.push(chunk)); req.on('end',()=>{payloads.push(JSON.parse(Buffer.concat(chunks)));res.destroy();}); return;}
  if (req.method === 'POST' && req.url === '/api/customize/admin/import-publish') {
   const chunks = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => payloads.push(JSON.parse(Buffer.concat(chunks))));
   if (dropAck) res.end = () => {res.destroy(); return res;};
  }
  if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();
 });
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await local.close(); await store.close(); await fs.rm(dir, {recursive: true, force: true});});
 const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#ee4477'}}).png().toBuffer();
 const asset = await local.saveAsset({name: 'original.png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64')});
 const product = createCatalogProduct(createProductType('tshirt', 'type'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'product'});
 product.slots = [{id: 'name', type: 'text', label: 'Name', required: false, x: .2, y: .2, width: .3, height: .1, fontSize: 24, maxLength: 100}];
 return {product, asset, bytes, factory, requests, payloads, get local(){return local;}, get store(){return store;},
  get remote(){return {origin: `http://127.0.0.1:${server.address().port}`, token};}, set dropReconcileAck(value){dropReconcileAck=value;}, set rejectImport(value){rejectImport=value;}, set dropAck(value){dropAck=value;}, set legacy(value){legacy=value;},
  async rotateToken(value){token=value;handler=createStorefrontHandler({store,adminToken:token});},
  async restart(){await local.close();await store.close();local=await createStorage({dataDir:path.join(dir,'local'),encrypt,decrypt});store=await factory();handler=createStorefrontHandler({store,adminToken:token});},
  post(body, pathname='/api/customize/admin/import-publish', auth=token){return fetch(`http://127.0.0.1:${server.address().port}${pathname}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+auth},body:JSON.stringify(body)});}
 };
}
async function cloudStoreFactory(t){
 const require=createRequire(import.meta.url),SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')}),db=new SQL.Database();t.after(()=>db.close());
 for(const name of ['0001_storefront.sql','0002_asset_grant_expiry.sql','0003_snapshot_write_cancellations.sql','0004_customization_recovery_indexes.sql'])db.run(await fs.readFile(new URL('../deploy/cloudflare/migrations/'+name,import.meta.url),'utf8'));
 const source=await fs.readFile(new URL('../deploy/cloudflare/src/index.ts',import.meta.url),'utf8'),assets=await fs.readFile(new URL('../deploy/cloudflare/src/storage-assets.ts',import.meta.url),'utf8');
 const assetCode=ts.transpileModule(assets,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,assetHandler=Function('exports',assetCode+';return exports.handleAssetRequest;')({});
 const code=ts.transpileModule(source.slice(source.indexOf('const COLLECTIONS'),source.indexOf('export class PodStorefrontContainer')),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,handler=Function('env','handleAssetRequest',code+';return storageRequest;')({},assetHandler),objects=new Map();
 const env={POD_STORAGE_ENCRYPTION_KEY:'round47-storage-encryption-key-at-least32',DB:{prepare(sql){return {sql,args:[],bind(...args){this.args=args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v);return this;},async run(){db.run(this.sql,this.args);return {meta:{changes:db.getRowsModified()}};},async first(){const statement=db.prepare(this.sql);statement.bind(this.args);try{return statement.step()?statement.getAsObject():null;}finally{statement.free();}},async all(){const result=db.exec(this.sql,this.args)[0];return {results:(result?.values||[]).map(row=>Object.fromEntries(result.columns.map((name,i)=>[name,row[i]])))};}};},async batch(entries){db.run('BEGIN');try{const results=[];for(const entry of entries)results.push(await entry.run());db.run('COMMIT');return results;}catch(error){db.run('ROLLBACK');throw error;}}},ASSETS:{async put(key,value){if(objects.has(key))return null;objects.set(key,Buffer.from(value));return {key};},async get(key){const bytes=objects.get(key);return bytes?{body:bytes,size:bytes.length}:null;},async delete(key){objects.delete(key);}}};
 return () => createCloudStorage({fetchImpl:(url,init)=>handler(new Request(url,init),env)});
}
for (const cloud of [false, true]) test(`unclaimed dispatched import can be reconciled after transport failure without allowing late claim, cloud=${cloud}`, async t => {
 const f = await fixture(t, cloud); f.rejectImport = true;
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote), {status: 502});
 assert.deepEqual(await f.store.list('customizations'), []);
 f.rejectImport = false;
 const result = await reconcileRemoteImportAttempt(f.local, f.product.id, f.remote);
 assert.equal(result.state, 'abandoned');
 const terminal = (await f.store.list('customizations'))[0]; assert.equal(terminal.unclaimed, true); assert.equal(terminal.cleanupComplete, true);
 for (const key of ['ownerId', 'token', 'assetIds']) assert.equal(Object.hasOwn(terminal, key), false);
 assert.equal((await f.post(f.payloads[0])).status, 409);
 assert.equal((await f.local.list('customizations')).find(row => row.kind === 'bridge-import-intent').state, 'reconciled');
});
for (const clear of [false, true]) test(`bridge selects only bound store content and preserves explicit empty description, clear=${clear}`, async t => {
 const f = await fixture(t);
 f.product.description = 'Base description';
 f.product.storeOverrides = {shop: {title: 'Shop title', description: clear ? '' : 'Shop description', currency: 'USD', prices: {}}, other: {title: 'Other title', description: 'Other description', currency: 'USD', prices: {}}};
 const unchanged = structuredClone(f.product);
 await f.local.upsert('remoteMaps', {id: 'shop:' + f.product.id, remoteId: 'gid://shopify/Product/1', catalogVariantIds: {[f.product.catalog.variants[0].id]: 'gid://shopify/ProductVariant/1'}});
 const published = await publishRemoteTemplate(f.local, f.product, f.remote, {storeId: 'shop'});
 assert.equal((await f.post({token: published.token, shopifyBinding: published.shopifyBinding}, '/api/customize/admin/activate-publication')).status, 200);
 const record = await f.store.get('customizations', published.templateId);
 assert.equal(record.template.product.title, 'Shop title');
 assert.equal(record.template.product.description, clear ? '' : 'Shop description');
 const response = await fetch(f.remote.origin + '/api/customize/template/' + published.token);
 assert.equal((await response.json()).title, 'Shop title');
 assert.deepEqual(f.product, unchanged); assert.deepEqual(await fs.readFile(f.asset.path), f.bytes);
});

async function independentServer(t, f) {
 const store = await f.factory(), handler = createStorefrontHandler({store, adminToken: f.remote.token});
 const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 t.after(async () => {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await store.close();});
 return {store, post: (body, pathname) => fetch(`http://127.0.0.1:${server.address().port}${pathname}`, {method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+f.remote.token},body:JSON.stringify(body)})};
}

for (const bound of [false, true]) for (const claimFirst of [false, true]) test(`independent D1 null CAS serializes unclaimed reconcile with delayed claim, bound=${bound}, claimFirst=${claimFirst}`, async t => {
 const f = await fixture(t, true); f.rejectImport = true;
 if(bound)await f.local.upsert('remoteMaps',{id:'shop:'+f.product.id,remoteId:'gid://shopify/Product/1',catalogVariantIds:{[f.product.catalog.variants[0].id]:'gid://shopify/ProductVariant/1'}});
 await assert.rejects(publishRemoteTemplate(f.local, f.product, f.remote,bound?{storeId:'shop'}:{}), {status:502}); f.rejectImport = false;
 const intent = (await f.local.list('customizations')).find(row=>row.kind==='bridge-import-intent'), b=await independentServer(t,f);
 const entered=gate(), release=gate(), compare=(claimFirst?b.store:f.store).compareImportAttempt;
 (claimFirst?b.store:f.store).compareImportAttempt = async (record,...rest)=>{if(record.state===(claimFirst?'abandoned':'pending')){entered.resolve();await release.promise;}return compare(record,...rest);};
 const body={attemptId:intent.attemptId,payloadHash:intent.payloadHash,...(bound?{shopifyBinding:intent.shopifyBinding}:{})};
 if(claimFirst){
  const reconcile=b.post(body,'/api/customize/admin/reconcile-import-attempt'); await entered.promise;
  const imported=await f.post(f.payloads[0]); assert.equal(imported.status,201); const receipt=await imported.json();
  release.resolve(); assert.equal((await reconcile).status,200);
  assert.equal(await f.store.get('customizations',receipt.templateId),null);
 }else{
  const imported=f.post(f.payloads[0]); await entered.promise;
  assert.equal((await b.post(body,'/api/customize/admin/reconcile-import-attempt')).status,200);
  release.resolve(); assert.equal((await imported).status,409);
 }
 const terminal=await f.store.get('customizations','bridge-import-attempt-'+intent.attemptId);
 assert.equal(terminal.state,'abandoned');assert.equal(terminal.cleanupComplete,true);
 assert.equal((await f.store.list('customizations')).filter(row=>row.kind==='template').length,0);
 for(const id of terminal.assetIds||[])assert.equal(await f.store.assetById(id),null);
 assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
for (const cloud of [false,true]) for (const failure of ['write','ack']) test(`unclaimed reconcile ${failure} failure keeps pending and terminal retry is safe after restart, cloud=${cloud}`,async t=>{
 const f=await fixture(t,cloud); f.rejectImport=true;await assert.rejects(publishRemoteTemplate(f.local,f.product,f.remote),{status:502});f.rejectImport=false;
 const compare=f.store.compareImportAttempt;
 if(failure==='write')f.store.compareImportAttempt=async()=>{throw new Error('Injected unclaimed tombstone write outage');};else f.dropReconcileAck=true;
 await assert.rejects(reconcileRemoteImportAttempt(f.local,f.product.id,f.remote),{status:502});
 const intent=(await f.local.list('customizations')).find(row=>row.kind==='bridge-import-intent');assert.equal(intent.state,'pending');
 f.store.compareImportAttempt=compare;f.dropReconcileAck=false;await f.restart();
 assert.equal((await reconcileRemoteImportAttempt(f.local,f.product.id,f.remote)).state,'abandoned');
 assert.equal((await f.post(f.payloads[0])).status,409);
 const terminal=await f.store.get('customizations','bridge-import-attempt-'+intent.attemptId);
 const exact={attemptId:intent.attemptId,payloadHash:intent.payloadHash};
 assert.equal((await f.post(exact,'/api/customize/admin/reconcile-import-attempt','wrong-credential')).status,403);
 assert.equal((await f.post({...exact,payloadHash:'f'.repeat(64)},'/api/customize/admin/reconcile-import-attempt')).status,409);
 assert.equal((await f.post({...exact,shopifyBinding:{storeId:'foreign',remoteProductId:'gid://shopify/Product/9'}},'/api/customize/admin/reconcile-import-attempt')).status,409);
 assert.deepEqual(await f.store.get('customizations',terminal.id),terminal);
});

for (const mode of ['html', 'clear-html', 'inherit', 'unbound']) test(`selected-store description source ${mode} reaches immutable customer snapshot without new HTML rendering`, async t=>{
 const f=await fixture(t);f.product.description='Base plain';f.product.descriptionHtml='<p>Base HTML</p>';
 const override={currency:'USD',prices:{},...(mode==='inherit'?{}:{title:'Store title'}),...(mode==='html'?{descriptionHtml:'<p>Store HTML</p>'}:mode==='clear-html'?{descriptionHtml:''}:{})};
 f.product.storeOverrides={shop:override,other:{title:'Foreign',descriptionHtml:'<p>Foreign</p>',currency:'USD',prices:{}}};
 await f.local.upsert('remoteMaps',{id:'shop:'+f.product.id,remoteId:'gid://shopify/Product/1',catalogVariantIds:{[f.product.catalog.variants[0].id]:'gid://shopify/ProductVariant/1'}});
 const before=structuredClone(f.product),options=mode==='unbound'?{}:{storeId:'shop'};
 const receipt=await publishRemoteTemplate(f.local,f.product,f.remote,options),record=await f.store.get('customizations',receipt.templateId);
 const title=mode==='inherit'||mode==='unbound'?before.title:'Store title';
 assert.equal(record.template.product.title,title);
 const expected=mode==='html'?'<p>Store HTML</p>':mode==='clear-html'?'':'<p>Base HTML</p>';
 assert.equal(record.template.product.descriptionHtml,expected);
 assert.equal(Object.hasOwn(record.template.product,'storeOverrides'),false);
 if(mode==='html'||mode==='clear-html')assert.equal(Object.hasOwn(record.template.product,'description'),false);else assert.equal(record.template.product.description,'Base plain');
 if(mode!=='unbound')assert.equal((await f.post({token:receipt.token,shopifyBinding:receipt.shopifyBinding},'/api/customize/admin/activate-publication')).status,200);
 const saved=await f.post({token:receipt.token,values:[],...(mode==='unbound'?{}:{variantId:'1'})},'/api/customize/snapshots');assert.equal(saved.status,201,await saved.clone().text());const result=await saved.json();
 const id=await f.store.getSecret('storefront-snapshot', (await import('node:crypto')).createHash('sha256').update(result.customizationToken).digest('hex'));
 const history=await f.store.get('customizations',id),preview=await f.store.assetById(history.previewAssetId),bytes=await fs.readFile(preview.path);
 assert.equal(history.template.product.title,title);assert.equal(history.template.product.descriptionHtml,expected);
 f.product.title='Changed base';f.product.storeOverrides.shop={title:'Changed store',description:'Changed content',currency:'USD',prices:{}};
 assert.deepEqual(await f.store.get('customizations',id),history);assert.deepEqual(await fs.readFile(preview.path),bytes);
 const customer=await fetch(f.remote.origin+'/api/customize/template/'+receipt.token).then(response=>response.json());assert.equal(customer.title,title);assert.equal(Object.hasOwn(customer.product,'descriptionHtml'),false);
 assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
test('new bridge and import reject malformed or oversized description fields before HTTP or owned writes',async t=>{
 const f=await fixture(t);const calls=f.requests.length;
 for(const value of [{bad:true},'x'.repeat(50001)])await assert.rejects(publishRemoteTemplate(f.local,{...f.product,descriptionHtml:value},f.remote),{status:400});
 assert.equal(f.requests.length,calls);
 await publishRemoteTemplate(f.local,{...f.product,descriptionHtml:'x'.repeat(50000)},f.remote);
 const original=await f.store.list('customizations');
 const response=await f.post({...f.payloads[0],attemptId:'668541ec-9bb7-45b8-82bb-38c66567e989',product:{...f.payloads[0].product,descriptionHtml:{bad:true}}});assert.equal(response.status,400);
 assert.deepEqual(await f.store.list('customizations'),original);
});
