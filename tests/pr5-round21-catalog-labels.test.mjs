import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProductType,validateProductType,createCatalogProduct,duplicateCatalogProduct} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
const fields=[['title',240,t=>t,(o,value)=>o.title=value],['sizeLabel',255,t=>t,(o,value)=>o.sizeLabel=value],['color name',255,t=>t.colors[0],(o,value)=>o.name=value],['size name',255,t=>t.sizes[0],(o,value)=>o.name=value]];
for(const [field,max,owner,set] of fields)test(`${field} enforces readiness limits while preserving draft and archived labels`,()=>{for(const status of ['draft','ready','archived'])for(const value of ['x'.repeat(max),'é'.repeat(max),'😀'.repeat(Math.floor(max/2))+(max%2?'x':'')]){const type=createProductType('tshirt');type.status=status;set(owner(type),value);const before=structuredClone(type);assert.doesNotThrow(()=>validateProductType(type));assert.deepEqual(type,before);set(owner(type),value+'x');if(status==='ready')assert.throws(()=>validateProductType(type),new RegExp(field==='title'?'type title':field));else assert.doesNotThrow(()=>validateProductType(type));}});
const design=(title,id='design')=>({id,title,imageUrl:'',createdAt:'2026-01-01T00:00:00Z',tags:[],version:1});
test('generated titles fit the local limit while preserving short titles and Unicode graphemes in source labels',()=>{const type=createProductType('tshirt','type','Short'),d=design('Short design');assert.equal(createCatalogProduct(type,d,{id:'short'}).title,'Short design - Short');type.title='🎨'.repeat(120);d.title='👨‍👩‍👧‍👦'.repeat(20);const before=structuredClone({type,d}),p=createCatalogProduct(type,d,{id:'long'});assert.ok(p.title.length<=240);const [left,right]=p.title.split(' - ');assert.ok(left&&right);const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'});for(const [label,allowed] of [[left,new Set(['👨‍👩‍👧‍👦','…'])],[right,new Set(['🎨','…'])]])assert.ok([...segments.segment(label)].every(item=>allowed.has(item.segment)));assert.deepEqual({type,d},before);assert.deepEqual(p.catalog.typeSnapshot,type);});
async function fixture(t){const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-catalog-labels-'));let app=await startServer({dataDir});t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});return {get app(){return app;},async restart(){await app.close();app=await startServer({dataDir});},post:async(route,value)=>fetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)})};}
test('actual type API rejects overlong labels without mutation, and max-length batch products save, duplicate and reopen',async t=>{const f=await fixture(t),type=createProductType('tshirt','long-type','T'.repeat(240));type.sizeLabel='L'.repeat(255);type.colors[0].name='C'.repeat(255);type.sizes[0].name='S'.repeat(255);let response=await f.post('/api/records/productTypes',type);assert.equal(response.status,200);const savedType=await response.json();for(const [field,max,owner,set] of fields){const invalid=structuredClone(savedType);set(owner(invalid),'x'.repeat(max+1));response=await f.post('/api/records/productTypes',invalid);assert.equal(response.status,400,await response.clone().text());assert.deepEqual(await f.app.store.get('productTypes',type.id),savedType);}const d=design('D'.repeat(240));response=await f.post('/api/records/designs',d);assert.equal(response.status,200);const batch={batchId:'long-batch',designId:d.id,items:[{typeId:type.id,productId:'long-product',colorIds:[type.colors[0].id],sizeIds:[type.sizes[0].id]}]};response=await f.post('/api/catalog/batch',batch);assert.equal(response.status,200);const result=await response.json();assert.deepEqual(result.errors,[]);assert.equal(result.products.length,1);const p=result.products[0];assert.ok(p.title.length<=240);assert.deepEqual(p.catalog.typeSnapshot,savedType);response=await f.post('/api/records/products',p);assert.equal(response.status,200,await response.clone().text());const saved=await response.json();const duplicate=duplicateCatalogProduct(saved,{id:'long-copy'});assert.ok(duplicate.title.length<=240);assert.ok(duplicate.title.endsWith(' (bản sao)'));response=await f.post('/api/records/products',duplicate);assert.equal(response.status,200,await response.clone().text());await f.restart();assert.deepEqual(await f.app.store.get('products',saved.id),saved);assert.deepEqual(await f.app.store.get('productTypes',type.id),savedType);assert.deepEqual((await f.app.store.get('designs',d.id)).title,d.title);});
test('exact-limit legacy migration and restart preserve source title, bytes, backups and previously authored type labels',async t=>{const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-label-migration-'));let store=await createStorage({dataDir}),app;let closed=false;t.after(async()=>{if(app)await app.close();else if(!closed)await store.close();await fs.rm(dataDir,{recursive:true,force:true});});const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64'),asset=await store.saveAsset({name:'legacy.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});const source={id:'legacy',title:'L'.repeat(240),kind:'tshirt',color:'#ffffff',price:29,artworkUrl:asset.url,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},createdAt:'2026-01-01T00:00:00Z',status:'ready',mockupIds:['historical']};const authored=createProductType('tshirt','authored-old','A'.repeat(300));await store.upsert('productTypes',authored);await store.upsert('products',source);await store.upsert('mockups',{id:'historical',productId:source.id,imageUrl:asset.url,status:'approved'});await store.close();closed=true;app=await startServer({dataDir});const migrated=await app.store.get('products',source.id);assert.equal(migrated.title,source.title);const synthetic=await app.store.get('productTypes',migrated.catalog.typeId);assert.ok(synthetic.title.length<=240);assert.ok(synthetic.title.endsWith(' (legacy)'));const backup=await app.store.get('catalogBackups','catalog-v1');assert.deepEqual(backup.products[0],source);assert.deepEqual(await app.store.get('productTypes',authored.id),authored);assert.deepEqual(await fs.readFile((await app.store.assetById(asset.id)).path),bytes);await app.close();app=await startServer({dataDir});assert.deepEqual(await app.store.get('products',source.id),migrated);assert.deepEqual(await app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await app.store.get('productTypes',authored.id),authored);});

test('draft labels remain editable but cannot become ready or enter a catalog batch', async t => {
  const f = await fixture(t);
  const type = createProductType('tshirt', 'draft-long-label');
  type.status = 'draft';
  type.sizes[0].name = 'S'.repeat(256);
  let response = await f.post('/api/records/productTypes', type);
  assert.equal(response.status, 200);
  const saved = await response.json();
  response = await f.post('/api/records/productTypes', {...saved, status: 'ready'});
  assert.equal(response.status, 400);
  assert.deepEqual(await f.app.store.get('productTypes', type.id), saved);
  await f.post('/api/records/designs', design('Draft design'));
  response = await f.post('/api/catalog/batch', {batchId: 'blocked-batch', designId: 'design', items: [{typeId: type.id, productId: 'blocked-product'}]});
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.products.length, 0);
  assert.match(result.errors[0].error, /must be ready/);
  assert.equal(await f.app.store.get('products', 'blocked-product'), null);
});

test('historical overlong sizes and partial legacy titles migrate to draft without rewriting labels or backup, and restart is idempotent', async t => {
  const {migrateCatalog} = await import('../shared/catalog.mjs');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-long-legacy-'));
  let store = await createStorage({dataDir}), app;
  t.after(async () => { if (app) await app.close(); await fs.rm(dataDir, {recursive: true, force: true}); });
  const source = {id: 'legacy-long', title: 'L'.repeat(240), kind: 'tshirt', color: '#ffffff', price: 29, artworkUrl: '', sizes: ['S'.repeat(256)], placement: {x: .2, y: .2, width: .6, height: .6, rotation: 0}, createdAt: '2026-01-01T00:00:00Z', status: 'ready'};
  await store.upsert('products', source);
  await migrateCatalog(store);
  const initial = await store.get('products', source.id);
  assert.equal(initial.status, 'draft');
  assert.equal(initial.catalog.typeSnapshot.sizes[0].name, source.sizes[0]);
  const type = await store.get('productTypes', initial.catalog.typeId);
  // Reproduce an older startup's partial saved type, before catalog product creation.
  const partial = {...type, title: `${source.title} (legacy)`, status: 'ready'};
  await store.upsert('productTypes', partial);
  await store.upsert('products', source);
  const backup = await store.get('catalogBackups', 'catalog-v1');
  await store.close();
  app = await startServer({dataDir});
  const migrated = await app.store.get('products', source.id);
  const repaired = await app.store.get('productTypes', type.id);
  assert.equal(migrated.status, 'draft');
  assert.deepEqual(repaired, {...partial, status: 'draft'});
  assert.equal(migrated.title, source.title);
  assert.deepEqual(migrated.sizes, source.sizes);
  assert.equal(migrated.catalog.typeSnapshot.title, partial.title);
  assert.deepEqual(await app.store.get('catalogBackups', 'catalog-v1'), backup);
  await app.close(); app = await startServer({dataDir});
  assert.deepEqual(await app.store.get('products', source.id), migrated);
  assert.deepEqual(await app.store.get('productTypes', type.id), repaired);
  assert.deepEqual(await app.store.get('catalogBackups', 'catalog-v1'), backup);
});

test('approved visual proof cannot promote a draft snapshot with overlong labels or forward them through Shopify', async t => {
  const {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, validateCatalogProduct} = await import('../shared/catalog.mjs');
  const {isCurrentApprovedMockup} = await import('../shared/mockup-readiness.mjs');
  const {syncShopifyProduct} = await import('../server/shopify.mjs');
  const f = await fixture(t);
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const asset = await f.app.store.saveAsset({name: 'proof.png', dataUrl});
  const type = createProductType('tshirt', 'proof-type');
  const product = createCatalogProduct(type, {...design('Proof'), imageUrl: asset.url}, {id: 'proof-product', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]});
  product.catalog.typeSnapshot.status = 'draft';
  product.catalog.typeSnapshot.sizes[0].name = 'S'.repeat(256);
  product.catalog.variants[0].sizeName = product.catalog.typeSnapshot.sizes[0].name;
  product.status = 'draft'; product.mockupIds = ['proof-mockup'];
  assert.doesNotThrow(() => validateCatalogProduct(product));
  const mockup = {id: 'proof-mockup', productId: product.id, status: 'approved', imageUrl: asset.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, product: structuredClone(product)}};
  assert.equal(isCurrentApprovedMockup(mockup, product), true);
  await f.app.store.upsert('mockups', mockup);
  await f.app.store.upsert('productTypes', product.catalog.typeSnapshot);
  let response = await f.post('/api/records/products', product);
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  for (const status of ['ready', 'synced']) {
    assert.throws(() => validateCatalogProduct({...saved, status}), /size name.*255/);
    if (status === 'ready') {
      response = await f.post('/api/records/products', {...saved, status});
      assert.equal(response.status, 400);
      assert.deepEqual(await f.app.store.get('products', product.id), saved);
    }
  }
  const nativeFetch = globalThis.fetch;
  let transportCalls = 0;
  globalThis.fetch = async () => {transportCalls++; throw new Error('Unexpected Shopify transport');};
  try {
    await assert.rejects(syncShopifyProduct({id: 'store-label', domain: 'fixture.myshopify.com'}, {...saved, status: 'ready'}, f.app.store), /size name.*255/);
    const variantOnly = structuredClone(saved);
    variantOnly.catalog.typeSnapshot.sizes[0].name = 'Valid';
    variantOnly.catalog.variants[0].sizeName = 'V'.repeat(256);
    await assert.rejects(syncShopifyProduct({id: 'store-label', domain: 'fixture.myshopify.com'}, variantOnly, f.app.store), /option names.*255/);
    assert.equal(transportCalls, 0);
  } finally {globalThis.fetch = nativeFetch;}
});
