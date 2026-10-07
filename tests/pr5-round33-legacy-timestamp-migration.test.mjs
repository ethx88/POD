import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createStorage} from '../server/storage.mjs';
import {createProductType,migrateCatalog} from '../shared/catalog.mjs';
const repairedAt='2026-10-08T00:00:00.000Z';
function legacy(id,createdAt) {return {id,title:`Legacy ${id}`,kind:'tshirt',color:'#ffffff',price:29,sizes:['S'],artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,status:'draft',createdAt,mockupIds:[]};}
async function fixture(t,source,partial) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'round33-timestamp-'));const store=await createStorage({dataDir});let app;
  t.after(async()=>{if(app)await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#ff3355'}}).png().toBuffer();const asset=await store.saveAsset({name:'immutable.png',dataUrl:`data:image/png;base64,${bytes.toString('base64')}`});
  source={...source,artworkUrl:asset.url,mockupIds:['history']};
  const history={id:'history',title:'History',productId:source.id,imageUrl:asset.url,createdAt:repairedAt,status:'approved',templateRecipe:{version:2,view:'front',product:structuredClone(source)}};
  await store.upsert('products',source);await store.upsert('mockups',history);if(partial)await store.upsert('productTypes',partial);await store.close();
  return {dataDir,source,history,asset,bytes,get app(){return app;},async start(){app=await startServer({dataDir});},async restart(){await app.close();app=undefined;app=await startServer({dataDir});},async post(collection,record){return fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(record)});}};
}
async function immutable(f,backup) {assert.deepEqual(await f.app.store.get('mockups','history'),f.history);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);if(backup)assert.deepEqual(await f.app.store.get('catalogBackups','catalog-v1'),backup);}
test('actual SQLite startup defers truthy legacy timestamps rejected by the generated type contract and explicit API repair resumes',async t=>{
  for(const createdAt of [1,true,{},[],['date'],'   ']) {
    const f=await fixture(t,legacy(`invalid-${typeof createdAt}-${Array.isArray(createdAt)?createdAt.length:'value'}`,createdAt));await f.start();
    assert.deepEqual(await f.app.store.get('products',f.source.id),f.source);assert.equal(await f.app.store.get('productTypes',`legacy-${f.source.id}`),null);assert.deepEqual(await f.app.store.list('designs'),[]);
    const backup=await f.app.store.get('catalogBackups','catalog-v1');assert.deepEqual(backup.products.find(row=>row.id===f.source.id),f.source);await immutable(f);
    await f.restart();assert.deepEqual(await f.app.store.get('products',f.source.id),f.source);await immutable(f,backup);
    const repair=await f.post('products',{...f.source,createdAt:repairedAt});assert.equal(repair.status,200,await repair.clone().text());await f.restart();
    const saved=await f.app.store.get('products',f.source.id);assert.ok(saved.catalog);assert.equal(saved.createdAt,repairedAt);assert.equal(saved.catalog.typeSnapshot.createdAt,repairedAt);await immutable(f,backup);
  }
});
test('valid timestamp strings including oversized historical strings retain the old contract; falsy values still use generated type timestamps',async t=>{
  for(const createdAt of [repairedAt,'legacy-date','X'.repeat(50000),null,false,0,'']) {
    const f=await fixture(t,legacy(`valid-${typeof createdAt}-${String(createdAt).length}`,createdAt));await f.start();const saved=await f.app.store.get('products',f.source.id);assert.ok(saved.catalog);assert.equal(saved.createdAt,createdAt);
    assert.equal(typeof saved.catalog.typeSnapshot.createdAt,'string');if(createdAt)assert.equal(saved.catalog.typeSnapshot.createdAt,createdAt);else assert.ok(saved.catalog.typeSnapshot.createdAt.trim());
    const backup=await f.app.store.get('catalogBackups','catalog-v1');assert.deepEqual(backup.products.find(row=>row.id===f.source.id),f.source);await f.restart();assert.deepEqual(await f.app.store.get('products',f.source.id),saved);await immutable(f,backup);
  }
});
test('owned partial type and foreign type collision stay immutable during timestamp deferral and valid repair resumes only the owned type',async t=>{
  for(const owned of [true,false]) {
    const source=legacy(owned?'owned-clock':'foreign-clock',1),type=createProductType('tshirt',`legacy-${source.id}`);if(owned)type.legacyProductId=source.id;
    const f=await fixture(t,source,type);await f.start();assert.deepEqual(await f.app.store.get('productTypes',type.id),type);assert.deepEqual(await f.app.store.get('products',source.id),f.source);
    const backup=await f.app.store.get('catalogBackups','catalog-v1');await f.restart();await immutable(f,backup);
    const invalid=structuredClone(type);invalid.id=`invalid-${type.id}`;invalid.createdAt=1;const response=await f.post('productTypes',invalid);assert.equal(response.status,400);assert.deepEqual(await f.app.store.get('productTypes',type.id),type);
    const repair=await f.post('products',{...f.source,createdAt:repairedAt});assert.equal(repair.status,200);await f.restart();const saved=await f.app.store.get('products',source.id);
    assert.equal(!!saved.catalog,owned);assert.deepEqual(await f.app.store.get('productTypes',type.id),type);await immutable(f,backup);
  }
});
test('timestamp deferral does not conceal old fatal source geometry, owned quad faults or unverified nonprintable back provenance',async t=>{
  for(const fault of ['geometry','quad','back']) {
    const source=legacy(`fatal-${fault}`,1);if(fault==='geometry')source.exportWidth=-1;if(fault==='back')source.kind='mousepad';
    const type=fault==='geometry'?undefined:createProductType(source.kind,`legacy-${source.id}`);
    if(type){type.legacyProductId=source.id;if(fault==='quad')type.surfaces[0].quad=[{x:0,y:0}];if(fault==='back')type.surfaces.push({...type.surfaces[0],id:'back',views:['back']});}
    const f=await fixture(t,source,type),store=await createStorage({dataDir:f.dataDir});
    const expected=fault==='geometry'?/surface widthMm/:fault==='quad'?/quad/i:/unverified nonprintable back/;
    await assert.rejects(migrateCatalog(store),expected);
    assert.deepEqual(await store.get('products',source.id),f.source);if(type)assert.deepEqual(await store.get('productTypes',type.id),type);
    assert.deepEqual(await store.get('mockups','history'),f.history);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);await store.close();
    await assert.rejects(f.start(),expected);
  }
});

test('proven synthetic legacy back repair survives timestamp deferral and subsequent API repair without changing raw evidence',async t=>{
  const source=legacy('proven-clock-back',1);source.kind='mousepad';
  const type=createProductType('mousepad',`legacy-${source.id}`);type.legacyProductId=source.id;
  const front={id:'front',name:'Mặt trước legacy',kind:'flat',widthMm:source.exportWidth*25.4/300,heightMm:source.exportHeight*25.4/300,dpi:300,safeInsetMm:0,handleGapMm:0,views:['front']};
  type.surfaces=[front,{...front,id:'back',name:'Mặt sau legacy',views:['back']}];
  const f=await fixture(t,source,type);await f.start();
  const repairedType=await f.app.store.get('productTypes',type.id);
  assert.deepEqual(repairedType,{...type,surfaces:[front]});assert.deepEqual(await f.app.store.get('products',source.id),f.source);
  const backup=await f.app.store.get('catalogBackups','catalog-v1');
  const repairBackups=(await f.app.store.list('catalogBackups')).filter(row=>row.sourceBackupId==='catalog-v1');assert.equal(repairBackups.length,1);
  assert.deepEqual(repairBackups[0].product,f.source);assert.deepEqual(repairBackups[0].productType,type);
  await f.restart();assert.deepEqual(await f.app.store.get('productTypes',type.id),repairedType);await immutable(f,backup);
  const response=await f.post('products',{...f.source,createdAt:repairedAt});assert.equal(response.status,200,await response.clone().text());await f.restart();
  const saved=await f.app.store.get('products',source.id);assert.ok(saved.catalog);assert.deepEqual(saved.catalog.typeSnapshot.surfaces,[front]);
  assert.deepEqual(await f.app.store.get('productTypes',type.id),repairedType);assert.deepEqual(await f.app.store.get('catalogBackups',repairBackups[0].id),repairBackups[0]);await immutable(f,backup);
});

test('deferred timestamps retain the existing owned Ready-to-Draft repair but fatal geometry prevents type writes',async t=>{
  for(const fatal of [false,true]) {
    const source=legacy(`owned-ready-clock-${fatal}`,1),type=createProductType('tshirt',`legacy-${source.id}`);type.legacyProductId=source.id;type.sizes[0].price=0;
    if(fatal)source.exportWidth=-1;
    const f=await fixture(t,source,type);
    if(fatal) {
      await assert.rejects(f.start(),/surface widthMm/);
      const store=await createStorage({dataDir:f.dataDir});assert.deepEqual(await store.get('productTypes',type.id),type);assert.deepEqual(await store.get('products',source.id),f.source);await store.close();
    } else {
      await f.start();assert.deepEqual(await f.app.store.get('productTypes',type.id),{...type,status:'draft'});assert.deepEqual(await f.app.store.get('products',source.id),f.source);
      const backup=await f.app.store.get('catalogBackups','catalog-v1');await f.restart();assert.deepEqual(await f.app.store.get('productTypes',type.id),{...type,status:'draft'});await immutable(f,backup);
    }
  }
});
