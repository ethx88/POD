import assert from 'node:assert/strict';
import test from 'node:test';
import {createProductType, createCatalogProduct, validateProductType} from '../shared/catalog.mjs';
import {catalogVisualState, isCurrentApprovedMockup, catalogLifestyleVisualState} from '../shared/mockup-readiness.mjs';
import {getSurfaceConfig} from '../src/lib/product-surfaces.mjs';

const makeProduct = type => createCatalogProduct(type, {id:'revision-design',title:'Artwork',imageUrl:'/samples/sunrise.png',createdAt:'2026-10-07T00:00:00Z',tags:[]}, {id:'revision-bowl',colorIds:[type.colors[0].id],sizeIds:[type.sizes[0].id]});

test('new bowl types pin r2 while missing revision remains the immutable legacy registry', () => {
  const type = createProductType('pet-bowl','revision-type');
  assert.equal(type.templateAssetRevision,'pet-bowl-r2');
  for (const view of ['front','back']) {
    assert.equal(getSurfaceConfig('pet-bowl',view).templateUrl,'/mockup-templates/v4/pet-bowl.png');
    const current = getSurfaceConfig('pet-bowl',view,type.templateAssetRevision);
    assert.equal(current.templateUrl,'/mockup-templates/v4/revisions/pet-bowl-r2/pet-bowl.png');
    for (const field of ['coverageLayerUrl','materialLayerUrl','shadowLayerUrl']) assert.match(current[field],/^\/mockup-templates\/v4\/revisions\/pet-bowl-r2\/layers\/pet-bowl-/);
  }
  assert.throws(()=>validateProductType({...type,templateAssetRevision:'unknown'}),/asset revision/i);
  assert.throws(()=>validateProductType({...createProductType('mug','other-type'),templateAssetRevision:'pet-bowl-r2'}),/asset revision/i);
});

test('native approval changes on asset revision; old snapshots and lifestyle artwork remain unchanged', () => {
  const oldType=createProductType('pet-bowl','revision-type'); delete oldType.templateAssetRevision;
  const old=makeProduct(oldType), current=structuredClone(old);
  current.catalog.typeSnapshot.templateAssetRevision='pet-bowl-r2';
  const recipe={version:2,templateRevision:'native-alpha-v4',view:'front',product:structuredClone(old)};
  const mockup={id:'revision-mockup',status:'approved',imageUrl:'/saved-approved.webp',productId:old.id,templateRecipe:recipe};
  assert.equal(isCurrentApprovedMockup(mockup,old),true);
  assert.equal(isCurrentApprovedMockup(mockup,current),false);
  assert.equal(Object.hasOwn(catalogVisualState(old,'native-alpha-v4','front'),'templateAssetRevision'),false);
  assert.equal(recipe.product.catalog.typeSnapshot.templateAssetRevision,undefined);
  const lifestyle={...recipe,backgroundUrl:'/photo.png',quad:[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}],texture:0,shadow:0,opacity:100,displacement:0};
  assert.deepEqual(catalogLifestyleVisualState(old,lifestyle),catalogLifestyleVisualState(current,lifestyle));
});

test('listing fingerprints pin captured asset revision without changing legacy content', async () => {
  const {catalogSyncFingerprint}=await import('../server/index.mjs');
  const type=createProductType('pet-bowl','listing-revision'); delete type.templateAssetRevision;
  const product=makeProduct(type), before=catalogSyncFingerprint(product);
  const next=structuredClone(product); next.catalog.typeSnapshot.templateAssetRevision='pet-bowl-r2';
  assert.notEqual(catalogSyncFingerprint(next),before);
  assert.equal(catalogSyncFingerprint(product),before);
});

test('snapshot renderer selects captured old/new assets in a disposable runtime', async t => {
  const {mkdtemp,cp,mkdir,writeFile,symlink,rm}=await import('node:fs/promises');
  const {default:path}=await import('node:path');
  const {default:os}=await import('node:os');
  const {fileURLToPath, pathToFileURL}=await import('node:url');
  const {default:sharp}=await import('sharp');
  const repo=fileURLToPath(new URL('../',import.meta.url));
  const temporary=await mkdtemp(path.join(os.tmpdir(),'bowl-revision-'));
  t.after(()=>rm(temporary,{recursive:true,force:true}));
  for(const dir of ['server','shared','src/lib']) await cp(path.join(repo,dir),path.join(temporary,dir),{recursive:true});
  await symlink(path.join(repo,'node_modules'),path.join(temporary,'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const rgba=async color=>sharp({create:{width:640,height:320,channels:4,background:color}}).png().toBuffer();
  for(const [revision,optical] of [[undefined,'#00000000'],['pet-bowl-r2','#ff0000']]) {
    const config=getSurfaceConfig('pet-bowl','front',revision);
    for(const [field,color] of [['templateUrl','#808080'],['coverageLayerUrl','#ffffff'],['materialLayerUrl',optical],['shadowLayerUrl','#00000000']]) {
      const file=path.join(temporary,'public',config[field]);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,await rgba(color));
    }
  }
  const {renderNativeSnapshotView}=await import(pathToFileURL(path.join(temporary,'server/native-snapshot.mjs')).href);
  const type=createProductType('pet-bowl','snapshot-revision');delete type.templateAssetRevision;
  const old=makeProduct(type); old.color='#00ff00'; old.exportWidth=320;old.exportHeight=320;
  const current=structuredClone(old);current.catalog.typeSnapshot.templateAssetRevision='pet-bowl-r2';
  const blank=await rgba('#00000000');
  for(const view of ['front','back']) {
    const legacy=await renderNativeSnapshotView(old,view,blank);
    const revised=await renderNativeSnapshotView(current,view,blank);
    assert.notDeepEqual(revised,legacy,`${view}: native renderer reads separate revision assets`);
    assert.deepEqual(await renderNativeSnapshotView(old,view,blank),legacy,'old captured snapshot stays deterministic');
  }
});

test('legacy migration preserves missing revision and saved types across restart', async t => {
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {default:os}=await import('node:os');const {default:path}=await import('node:path');
  const {createStorage}=await import('../server/storage.mjs');const {migrateCatalog}=await import('../shared/catalog.mjs');
  const dir=await mkdtemp(path.join(os.tmpdir(),'bowl-migration-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=await createStorage({dataDir:dir});
  const type=createProductType('pet-bowl','saved-old-type');delete type.templateAssetRevision;
  await store.upsert('productTypes',type);
  const legacy=makeProduct(type);delete legacy.catalog;
  await store.upsert('products',legacy);
  await migrateCatalog(store);
  const migrated=await store.get('products',legacy.id);
  assert.equal(migrated.catalog.typeSnapshot.templateAssetRevision,undefined);
  assert.deepEqual(await store.get('productTypes',type.id),type);
  await migrateCatalog(store);
  assert.deepEqual(await store.get('products',legacy.id),migrated);
});

test('actual API rejects unknown legacy revisions and persists captured catalog old/new revisions', async t => {
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {default:os}=await import('node:os');const {default:path}=await import('node:path');
  const {startServer}=await import('../server/index.mjs');
  const dir=await mkdtemp(path.join(os.tmpdir(),'bowl-revision-api-'));
  const app=await startServer({port:0,dataDir:dir});
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
  const post=record=>fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(record)});
  const type=createProductType('pet-bowl','api-revision-type');delete type.templateAssetRevision;
  const old=makeProduct(type), next=structuredClone(old);next.id='new-revision-product';next.catalog.typeSnapshot.templateAssetRevision='pet-bowl-r2';
  const legacy=structuredClone(old);delete legacy.catalog;
  for (const bad of [{...legacy,templateAssetRevision:'unknown'},{...legacy,kind:'mug',templateAssetRevision:'pet-bowl-r2'}]) assert.equal((await post(bad)).status,400);
  for(const item of [old,next]) {
    await app.store.upsert('productTypes',item.catalog.typeSnapshot);
    const response=await post(item);assert.equal(response.status,200,await response.clone().text());
    const stored=await app.store.get('products',item.id);
    assert.deepEqual(stored.catalog.typeSnapshot,item.catalog.typeSnapshot);
    const state=await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
    assert.deepEqual(state.products.find(product=>product.id===item.id).catalog.typeSnapshot,item.catalog.typeSnapshot);
  }
});
