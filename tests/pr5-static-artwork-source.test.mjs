import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {mkdtemp, mkdir, writeFile, readFile, symlink, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {loadStaticArtwork, renderPrintArtworkView, createStorefrontHandler, publishRemoteTemplate} from '../server/storefront.mjs';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';

const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
const png = await sharp({create:{width:8,height:8,channels:4,background:'#19c8e5'}}).png().toBuffer();
async function fixture(t) {
  const root=await mkdtemp(path.join(os.tmpdir(),'pod-static-root-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(path.join(root,'foo.png'),png);
  return root;
}
test('static resolver preserves PNG/JPEG/WebP bytes for rooted, relative and encoded local paths',async t=>{
  const root=await fixture(t);await mkdir(path.join(root,'folder'));
  for(const format of ['png','jpeg','webp']) {
    const bytes=await sharp(png).toFormat(format).toBuffer();await writeFile(path.join(root,'folder',`photo.${format}`),bytes);
    for(const source of [`/folder/photo.${format}`,`folder/photo.${format}`,`./folder/photo.${format}`,`/folder/photo.${format}?v=1#preview`]) assert.deepEqual(await loadStaticArtwork(source,root),bytes);
  }
  await writeFile(path.join(root,'space photo.png'),png);
  assert.deepEqual(await loadStaticArtwork('/space%20photo.png',root),png);
  assert.deepEqual(await loadStaticArtwork('/foo.png',root),png);
});
test('static resolver refuses schemes, authorities, raw/encoded traversal and reserved API paths',async t=>{
  const root=await fixture(t);await mkdir(path.join(root,'api'));await mkdir(path.join(root,'assets'));
  await writeFile(path.join(root,'api','foo.png'),png);await writeFile(path.join(root,'assets','foo.png'),png);
  const before=await readFile(path.join(root,'foo.png'));
  for(const source of ['https://evil.test/foo.png','http://pod-static.invalid/foo.png','file:///foo.png','data:image/png;base64,AA==','blob:http://localhost/id','//evil.test/foo.png','\\\\evil.test/foo.png','/\\evil.test/foo.png','../foo.png','/../foo.png','folder/../foo.png','/%2e%2e/foo.png','/%252e%252e/foo.png','/%2f%2fevil.test/foo.png','/folder%2f..%2ffoo.png','/%5cevil.test/foo.png','/%00foo.png','/foo%ZZ.png','/api/foo.png','/assets/foo.png']) assert.equal(await loadStaticArtwork(source,root),null,source);
  assert.deepEqual(await readFile(path.join(root,'foo.png')),before);
});
test('static resolver fails closed for outside symlinks, directories, missing, nonimage, unsupported and oversized files',async t=>{
  const root=await fixture(t),outside=await mkdtemp(path.join(os.tmpdir(),'pod-static-outside-'));
  t.after(()=>rm(outside,{recursive:true,force:true}));await writeFile(path.join(outside,'secret.png'),png);
  await symlink(path.join(outside,'secret.png'),path.join(root,'outside.png'));
  await symlink(outside,path.join(root,'outside-dir'));
  await writeFile(path.join(root,'not-image.txt'),'merchant metadata');
  await writeFile(path.join(root,'unsupported.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>');
  await writeFile(path.join(root,'too-large.png'),Buffer.alloc(12*1024*1024+1));
  await mkdir(path.join(root,'directory.png'));
  for(const source of ['/outside.png','/outside-dir/secret.png','/missing.png','/not-image.txt','/unsupported.svg','/too-large.png','/directory.png']) assert.equal(await loadStaticArtwork(source,root),null,source);
  assert.deepEqual(await readFile(path.join(outside,'secret.png')),png);
});
test('actual API save/readback renders local static artwork through the production public root',async t=>{
  const dir=await mkdtemp(path.join(publicRoot,'.pod-static-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(path.join(dir,'foo.png'),png);
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'pod-static-api-')),app=await startServer({dataDir});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const relative=`${path.basename(dir)}/foo.png`;
  for(const [index,src] of [`/${relative}`,relative].entries()) {
    const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Static design',imageUrl:''},{id:`static-product-${index}`});
    product.catalog.layouts[0].layers=[{id:'photo',type:'image',src,name:'Photo',visible:true,locked:false,x:.2,y:.2,width:.6,height:.6,rotation:0}];
    await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const response=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(product)});
    assert.equal(response.status,200,await response.clone().text());const saved=await response.json();
    const reopened=await app.store.get('products',saved.id);assert.deepEqual(reopened,saved);
    const rendered=await renderPrintArtworkView(app.store,{product:reopened,slots:[]},{});
    const {data,info}=await sharp(rendered).ensureAlpha().raw().toBuffer({resolveWithObject:true});const center=(Math.floor(info.height/2)*info.width+Math.floor(info.width/2))*4;
    assert.deepEqual([...data.subarray(center,center+4)],[25,200,229,255]);assert.equal(reopened.catalog.layouts[0].layers[0].src,src);
  }
  assert.deepEqual(await readFile(path.join(dir,'foo.png')),png);
  const local=await app.store.get('products','static-product-1');
  const adminToken='static-artwork-fixture-admin-token-12345';
  const handler=createStorefrontHandler({store:app.store,adminToken});
  const remote=http.createServer(async(req,res)=>{if(!await handler(req,res,new URL(req.url,'http://localhost')))res.writeHead(404).end();});
  await new Promise(resolve=>remote.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>remote.close(resolve)));
  const publishProduct={...local,slots:[{id:'name',type:'text',label:'Name',required:false,x:.1,y:.1,width:.5,height:.1,fontSize:24,color:'#111111',maxLength:20}]};
  const before=structuredClone(publishProduct);
  await publishRemoteTemplate(app.store,publishProduct,{origin:`http://127.0.0.1:${remote.address().port}`,token:adminToken});
  assert.deepEqual(publishProduct,before,'bridge must not rewrite the local saved source');
  const imported=(await app.store.list('customizations')).find(record=>record.kind==='template').template;
  const importedUrl=imported.product.catalog.layouts[0].layers[0].src;
  assert.match(importedUrl,/^\/assets\//);
  const copied=await readFile((await app.store.assetById(importedUrl.split('/').pop())).path);
  const originalPixels=await sharp(png).raw().toBuffer(),copiedPixels=await sharp(copied).raw().toBuffer();assert.deepEqual(copiedPixels,originalPixels);
  await rm(dir,{recursive:true,force:true});
  assert.ok((await renderPrintArtworkView(app.store,imported,{})).length,'imported bytes render after local static files are removed');
  for(const setter of [v=>{v.catalog.layouts[0].layers[0].src=relative;},v=>{delete v.catalog.layouts[0].layers;v.catalog.layouts[0].artworkUrl=relative;}]) {
    const missing=structuredClone(local);setter(missing);await assert.rejects(()=>renderPrintArtworkView(app.store,{product:missing,slots:[]},{}),/Không đọc được ảnh/);
  }

  const asset=await app.store.saveAsset({name:'owned.png',dataUrl:'data:image/png;base64,'+png.toString('base64')});
  assert.deepEqual(await readFile((await app.store.assetById(asset.id)).path),png);
  const owned=createCatalogProduct(createProductType('tshirt'),{id:'owned-design',title:'Owned',imageUrl:asset.url},{id:'owned-product'});
  assert.ok((await renderPrintArtworkView(app.store,{product:owned,slots:[]},{})).length);
});
