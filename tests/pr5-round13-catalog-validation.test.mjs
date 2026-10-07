import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createProductType, createCatalogProduct, validateProductType, validateCatalogProduct} from '../shared/catalog.mjs';
import {PRODUCT_KINDS} from '../shared/product-kinds.mjs';
import {PRODUCT_SURFACES} from '../src/lib/product-surfaces.mjs';
import {startServer} from '../server/index.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';

const rectangle = [{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}];
const invalidQuads = {
  collapsed: Array.from({length:4},()=>({x:.2,y:.2})),
  crossed: [rectangle[0],rectangle[2],rectangle[1],rectangle[3]],
  concave: [{x:.1,y:.1},{x:.9,y:.1},{x:.3,y:.3},{x:.1,y:.9}],
  offCanvas: [{x:-.01,y:.1},...rectangle.slice(1)],
  tooSmall: [{x:.1,y:.1},{x:.11,y:.1},{x:.11,y:.11},{x:.1,y:.11}],
  collinear: [{x:.1,y:.1},{x:.5,y:.1},{x:.9,y:.1},{x:.1,y:.9}],
};
const invalidSources = ['blob:http://localhost/session', 'data:image/gif;base64,R0lG', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png,raw', 'data:image/png;base64,%%%%', 'data:image/png;base64,A===', 'data:image/png;base64,', 'data:image/jpg;base64,AA=='];
function product() {return createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:'/assets/a11'},{id:'product'});}
function image(src) {return {id:'photo',type:'image',src,visible:true,locked:false,name:'Photo',x:.2,y:.2,width:.6,height:.6,rotation:0};}
for (const [name,quad] of Object.entries(invalidQuads)) test(`reject ${name} quad in type and embedded snapshot without mutation`,()=>{
  const type=createProductType('tshirt'); type.surfaces[0].quad=quad; const before=structuredClone(type);
  assert.throws(()=>validateProductType(type),/quad/i); assert.deepEqual(type,before);
  const next=product(); next.catalog.typeSnapshot.surfaces[0].quad=quad;
  assert.throws(()=>validateCatalogProduct(next),/quad/i);
});
test('all calibrated native quads and both convex orientations remain valid',()=>{
  for(const kind of PRODUCT_KINDS) assert.equal(validateProductType(createProductType(kind)).kind,kind);
  for(const [kind,views] of Object.entries(PRODUCT_SURFACES)) for(const surface of Object.values(views)) {
    const type=createProductType(kind); type.surfaces[0].quad=surface.quad; validateProductType(type);
    type.surfaces[0].quad=[...surface.quad].reverse(); validateProductType(type);
  }
  const type=createProductType('tshirt'); type.surfaces[0].quad=rectangle; validateProductType(type);
});
for(const currency of ['US','USD ','usd',' USD','USDD','']) test(`reject non-normalized currency ${JSON.stringify(currency)}`,()=>{
  const type=createProductType('tshirt'); type.currency=currency; assert.throws(()=>validateProductType(type),/currency/i);
  const next=product(); next.catalog.typeSnapshot.currency=currency; assert.throws(()=>validateCatalogProduct(next),/currency/i);
});
test('normalized currency codes remain valid and format without throwing',()=>{
  for(const currency of ['USD','VND','EUR','GBP','JPY','XXX']) {const type=createProductType('tshirt');type.currency=currency;validateProductType(type);assert.doesNotThrow(()=>new Intl.NumberFormat('en',{style:'currency',currency}).format(29));}
});
const sourceSetters = {
  layer:(next,src)=>{next.catalog.layouts[0].layers=[image(src)];},
  primary:(next,src)=>{next.artworkUrl=src;},
  back:(next,src)=>{next.backArtworkUrl=src;},
  layout:(next,src)=>{next.catalog.layouts[0].artworkUrl=src;},
  secondary:(next,src)=>{next.catalog.layouts[0].secondaryArtworkUrl=src;},
  color:(next,src)=>{next.catalog.layouts[0].colorArtworks={[next.catalog.selectedColorId]:src};},
};
for(const [name,set] of Object.entries(sourceSetters)) test(`all ${name} persisted artwork sources reject transient and unsupported encoded images`,()=>{
  for(const src of invalidSources) {const next=product();set(next,src);const before=structuredClone(next);assert.throws(()=>validateCatalogProduct(next),/source|artwork|origin/i,src);assert.deepEqual(next,before);}
});
test('empty slots, local paths and supported base64 images remain valid',()=>{
  for(const src of ['', '/assets/a11','/samples/art.png','relative.png','data:image/png;base64,AA==','data:image/jpeg;base64,AA==','data:image/webp;base64,AA==']) {
    const next=product(); next.catalog.layouts[0].layers=[image(src)];validateCatalogProduct(next);
  }
});
test('API rejects malformed type/snapshot/source before storage and preserves renderable saved assets',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'pod-round13-validation-'));const app=await startServer({dataDir:dir});
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
  const png=await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();
  const dataUrl='data:image/png;base64,'+png.toString('base64');const asset=await app.store.saveAsset({name:'photo.png',dataUrl});
  const type=createProductType('tshirt'); const next=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:asset.url},{id:'round13-product'});
  next.catalog.layouts[0].layers=[image(dataUrl)];
  const post=async(collection,value)=>fetch(`http://127.0.0.1:${app.port}/api/records/${collection}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  let response=await post('productTypes',type);assert.equal(response.status,200,await response.clone().text());const storedType=await response.json();
  response=await post('products',next);assert.equal(response.status,200,await response.clone().text());const saved=await response.json();
  for(const mutate of [v=>{v.surfaces[0].quad=invalidQuads.crossed;},v=>{v.currency='US';}]) {
    const invalid=structuredClone(storedType);mutate(invalid);assert.equal((await post('productTypes',invalid)).status,400);assert.deepEqual(await app.store.get('productTypes',storedType.id),storedType);
  }
  for(const mutate of [v=>{v.catalog.typeSnapshot.surfaces[0].quad=invalidQuads.collapsed;},v=>{v.catalog.typeSnapshot.currency='USD ';},...invalidSources.map(src=>v=>{v.catalog.layouts[0].layers[0].src=src;})]) {
    for (const status of ['draft','ready','synced']) {
      const invalid=structuredClone(saved);invalid.status=status;mutate(invalid);const rejected=await post('products',invalid);
      assert.equal(rejected.status,400);assert.match(await rejected.text(),/quad|currency|source|origin/i);
      assert.deepEqual(await app.store.get('products',saved.id),saved);
    }
  }
  const reopened=await app.store.get('products',saved.id);const rendered=await renderPrintArtworkView(app.store,{product:reopened,slots:[]},{});
  const {data,info}=await sharp(rendered).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const center=(Math.floor(info.height/2)*info.width+Math.floor(info.width/2))*4;
  assert.deepEqual([...data.subarray(center,center+4)],[25,200,229,255]);
  const persistedAsset=await app.store.assetById(asset.id);assert.deepEqual(await readFile(persistedAsset.path),png);
});
