import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {createCatalogProduct,createProductType} from '../shared/catalog.mjs';
import {renderPrintArtworkView,publishRemoteTemplate} from '../server/storefront.mjs';
const huge=await sharp({create:{width:8001,height:5000,channels:3,background:'#ffffff'}}).png().toBuffer();
const dataUrl='data:image/png;base64,'+huge.toString('base64');
function product(source=dataUrl){const p=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});p.slots=[{id:'photo',type:'image',label:'Photo',required:false,x:.1,y:.1,width:.2,height:.2,fit:'contain'}];p.catalog.typeSnapshot.surfaces[0].dpi=30;p.catalog.layouts[0].layers=[{id:'inline',type:'image',src:source,x:.1,y:.1,width:.8,height:.8,rotation:0}];return p;}
test('inline catalog compressed PNG over 40 million pixels is rejected before render decoding',async()=>{
  assert.ok(huge.length<12*1024*1024);
  const resize=sharp.prototype.resize;let decode=0;
  sharp.prototype.resize=function(...args){if(this.options.input?.buffer?.equals(huge)){decode++;throw new Error('Oversized inline decode reached');}return resize.apply(this,args);};
  try{await assert.rejects(renderPrintArtworkView({}, {product:product(),slots:[]},{},'front'),e=>e.status===400&&/40.*million|40 triệu|pixel/i.test(e.message));assert.equal(decode,0);}finally{sharp.prototype.resize=resize;}
});
test('inline oversized artwork is rejected before bridge normalization or HTTP dispatch',async()=>{
  const originalFetch=globalThis.fetch;let dispatched=0;
  globalThis.fetch=async()=>{dispatched++;throw new Error('Oversized bridge dispatch reached');};
  try{await assert.rejects(publishRemoteTemplate({},product(),{origin:'https://fixture.example',token:'fixture-secret'}),e=>e.status===400&&/40.*million|40 triệu|pixel/i.test(e.message));assert.equal(dispatched,0);}finally{globalThis.fetch=originalFetch;}
});

test('compressed WebP and internal artwork obey the same metadata gate before decode',async()=>{
 const webp=await sharp({create:{width:8001,height:5000,channels:3,background:'#ffffff'}}).webp({quality:1}).toBuffer();
 assert.ok(webp.length<12*1024*1024);
 const store={assetById:async()=>({data:huge})};
 for(const [s,p]of [[{},product('data:image/webp;base64,'+webp.toString('base64'))],[store,product('/assets/11111111-1111-4111-8111-111111111111')]])await assert.rejects(renderPrintArtworkView(s,{product:p,slots:[]},{},'front'),e=>e.status===400&&/40 triệu/.test(e.message));
});

test('exact 40 million pixel source passes metadata validation without decoding its full raster in the test',async()=>{
 const boundary=await sharp({create:{width:8000,height:5000,channels:3,background:'#ffffff'}}).png().toBuffer(),resize=sharp.prototype.resize;let passed=0;
 sharp.prototype.resize=function(...args){if(this.options.input?.buffer?.equals(boundary)){passed++;throw new Error('Allowed boundary reached decode');}return resize.apply(this,args);};
 try{await assert.rejects(renderPrintArtworkView({}, {product:product('data:image/png;base64,'+boundary.toString('base64')),slots:[]},{},'front'),/Allowed boundary reached decode/);assert.equal(passed,1);}finally{sharp.prototype.resize=resize;}
});

test('portable PNG JPEG WebP rendering preserves historical source buffers',async()=>{
 for(const format of ['png','jpeg','webp']){
  const source=await sharp({create:{width:8,height:8,channels:3,background:'#ff0000'}})[format]().toBuffer(),before=Buffer.from(source);
  const store={assetById:async()=>({data:source})};
  const rendered=await renderPrintArtworkView(store,{product:product('/assets/11111111-1111-4111-8111-111111111111'),slots:[]},{},'front');assert.equal((await sharp(rendered).metadata()).format,'png');assert.deepEqual(source,before);
  const inline=await renderPrintArtworkView({}, {product:product(`data:image/${format==='jpeg'?'jpeg':format};base64,`+source.toString('base64')),slots:[]},{},'front');assert.deepEqual(inline,rendered);
 }
});

test('public snapshot rejects oversized API-authored inline layer before decoding or persisting snapshot artifacts',async t=>{
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');const {startServer}=await import('../server/index.mjs');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round24-inline-api-')),app=await startServer({dataDir:root});t.after(async()=>{await app.close();await fs.rm(root,{recursive:true,force:true});});
 const post=(route,body)=>fetch(`http://127.0.0.1:${app.port}`+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const p=product();await app.store.upsert('productTypes',p.catalog.typeSnapshot);const authored=await post('/api/records/products',p);assert.equal(authored.status,200,await authored.clone().text());
 const publish=await post('/api/customize/publish',{productId:p.id});assert.equal(publish.status,201,await publish.clone().text());const {token}=await publish.json(),before=await app.store.list('customizations');
 let writes=0;const save=app.store.saveAsset;app.store.saveAsset=async(...args)=>{writes++;return save(...args);};
 const response=await post('/api/customize/snapshots',{token,values:[],attemptId:'11111111-1111-4111-8111-111111111111'});assert.equal(response.status,400,await response.clone().text());assert.equal(writes,0);assert.deepEqual(await app.store.list('customizations'),before);
 assert.deepEqual(await app.store.get('products',p.id),await authored.json());
 const {createStorage}=await import('../server/storage.mjs');const disk=await createStorage({dataDir:root});try{assert.deepEqual(await disk.list('customizations'),before);assert.equal((await disk.get('products',p.id)).catalog.layouts[0].layers[0].src,dataUrl);}finally{await disk.close();}
});

test('inline sources enforce 12 MB and reject non-raster data hidden under a PNG MIME label',async()=>{
 const oversized='data:image/png;base64,'+Buffer.alloc(12*1024*1024+1).toString('base64');
 await assert.rejects(renderPrintArtworkView({}, {product:product(oversized),slots:[]},{},'front'),e=>e.status===400&&/12 MB/.test(e.message));
 const svg='data:image/png;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>').toString('base64');
 await assert.rejects(renderPrintArtworkView({}, {product:product(svg),slots:[]},{},'front'),e=>e.status===400&&/PNG/.test(e.message));
});
