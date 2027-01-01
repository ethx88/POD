import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,createCatalogProduct,duplicateCatalogProduct,hasCatalogSnapshot,validateCatalogProduct,validateProductType,validateStoreOverrides} from '../shared/catalog.mjs';
import {PRODUCT_KINDS} from '../shared/product-kinds.mjs';
const src=(path,kind)=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,kind);
const list=src('../src/pages/Products.tsx',ts.ScriptKind.TSX),editor=src('../src/editor/ProductEditor.tsx',ts.ScriptKind.TSX),app=src('../src/App.tsx',ts.ScriptKind.TSX),api=src('../src/lib/api.ts',ts.ScriptKind.TS);
const server=src('../server/index.mjs',ts.ScriptKind.JS),shopify=src('../server/shopify.mjs',ts.ScriptKind.JS);
function one(root,pred,name){const found=[];function visit(n){if(pred(n))found.push(n);ts.forEachChild(n,visit)}visit(root);assert.equal(found.length,1,name);return found[0];}
const decl=(root,name)=>one(root,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(root).replace(/^export\s+/,'');
const variable=(root,name)=>one(root,n=>ts.isVariableDeclaration(n)&&n.name.getText(root)===name,name).getText(root);
const evalCode=(code,ret,bindings={})=>{const out=ts.transpileModule(code+'\nreturn '+ret+';',{compilerOptions:{target:ts.ScriptTarget.ES2022},reportDiagnostics:true});assert.deepEqual(out.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),out.outputText)(...Object.values(bindings));};
const needsCatalogRepair=evalCode(decl(list,'needsCatalogRepair'),'needsCatalogRepair',{hasCatalogSnapshot});
const copyName=evalCode('const '+variable(api,'copyName'),'copyName');
const stamp='2027-01-02T00:00:00.000Z',copyStamp='2027-01-02T01:00:00.000Z',suffix=' (bản sao)',art='/samples/qa.png';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const plain=x=>JSON.parse(JSON.stringify(x));
const serverNames=['assertObject','assertString','assertId','assertFinite','validatePlacement','validateSlots','safeAssetUrl','validateRasterArtworkSource','validateRecord'];
const serverCode=[one(server,n=>ts.isClassDeclaration(n)&&n.name?.text==='HttpError','HttpError').getText(server),'const '+variable(server,'ID_PATTERN')+';','const '+variable(server,'PRODUCT_KIND_SET')+';',...serverNames.map(n=>decl(server,n)),decl(shopify,'validateProductTags'),decl(shopify,'validateProductDescription')].join('\n');
const validateRecord=Function('PRODUCT_KINDS','validateCatalogProduct','validateProductType','validateStoreOverrides',serverCode+'\nreturn validateRecord;')(PRODUCT_KINDS,validateCatalogProduct,validateProductType,validateStoreOverrides);
const editorNode=one(app,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(app)==='ProductEditor','actual ProductEditor mount props');
const editorAttr=one(editorNode,n=>ts.isJsxAttribute(n)&&n.name.getText(app)==='onDuplicate','actual App duplicate callback').initializer.expression.getText(app);
function makeProduct(name,title){
 const type=createProductType('tshirt','type-'+name,'QA');type.createdAt=stamp;type.updatedAt=stamp;type.colors=type.colors.slice(0,1);type.sizes=type.sizes.slice(0,2);type.combinations=type.colors.flatMap(c=>type.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 let p=createCatalogProduct(type,{id:'design-'+name,title:'Ảnh QA',imageUrl:art,createdAt:stamp},{id:'product-'+name,batchId:'batch-qa'});
 p.createdAt=stamp;p.title=title;p.status='synced';p.tags=['QA','Tiếng Việt'];p.description='Mô tả';p.descriptionHtml='<p>Mô tả</p>';p.catalog.variants[1].enabled=false;p.catalog.variants[0].priceOverride=true;p.catalog.variants[1].price=40;
 p.slots=[{id:'slot-text',label:'Tên',type:'text',required:true,x:.1,y:.1,width:.2,height:.2,fontSize:24,color:'#112233',maxLength:40},{id:'slot-img',label:'Ảnh',type:'image',required:false,x:.4,y:.4,width:.2,height:.2,fit:'contain'}];
 const [a,b]=p.catalog.variants;p.storeOverrides={'qa-usd':{currency:'USD',title:'QA USD',prices:{[a.id]:31}},'qa-eur':{currency:'EUR',description:'QA EUR',prices:{[a.id]:29,[b.id]:39}}};
 // Historical synthetic metadata must not be cloned as remote/mockup ownership.
 Object.assign(p,{mockupIds:['qa-mockup'],remoteId:'qa-remote',remoteProductId:'qa-remote-product',remoteVariantIds:['qa-remote-variant'],remoteMaps:{qa:'old'},lastSync:stamp,syncedAt:stamp,syncStatus:'synced'});
 assert.strictEqual(validateCatalogProduct(p),p);validateRecord('products',plain(p));return p;
}
function canonical(p,name){const c=duplicateCatalogProduct(p,{id:'copy-'+name,now:copyStamp});validateRecord('products',plain(c));return c;}
function transport(p,name,{fail=false}={}){
 const calls=[],accepted=[],notices=[],opened=[],busy=[],ids=[];let refresh=0;
 const newId=evalCode('const '+variable(api,'newId'),'newId',{crypto:{randomUUID(){const id=ids.length?'copy-'+name+'-slot-'+ids.length:'copy-'+name;ids.push(id);return id;}}});
 // Transparent mock transport: real api and saveRecord bodies, no network or store.
 async function fetch(url,req){assert.equal(url,'/api/records/products');assert.equal(req.method,'POST');assert.deepEqual(req.headers,{'Content-Type':'application/json'});const record=JSON.parse(req.body);const row={url,method:req.method,record,validation:null};calls.push(row);
  try{validateRecord('products',record);row.validation={ok:true};}
  catch(e){row.validation={ok:false,status:e.status,message:e.message};return {ok:false,status:e.status,json:async()=>({error:e.message})};}
  if(fail)return {ok:false,status:503,json:async()=>({error:'QA transport refused'})};
  accepted.push(record);return {ok:true,status:200,json:async()=>record};
 }
 const realApi=evalCode(decl(api,'api'),'api',{fetch});
 const saveRecord=evalCode('const '+variable(api,'saveRecord'),'saveRecord',{api:realApi});
 const notify=(...args)=>notices.push(args);
 const studio={refresh:async()=>{refresh++},notify};
 const editorDuplicate=evalCode('const result = '+editorAttr+';','result',{saveRecord,refresh:studio.refresh,notify,openEditor:x=>opened.push(plain(x))});
 const listDuplicate=evalCode(decl(list,'duplicate'),'duplicate',{needsCatalogRepair,studio,saveRecord,duplicateCatalogProduct,newId,now:()=>copyStamp,copyName});
 const handleDuplicate=evalCode(decl(editor,'handleDuplicate'),'handleDuplicate',{draft:p,setBusy:x=>busy.push(x),duplicateCatalogProduct:(product,options)=>{assert.equal(options,undefined);assert.equal(product,p);return duplicateCatalogProduct(product,{id:'copy-'+name,now:copyStamp})},onDuplicate:editorDuplicate,onNotify:notify,crypto:{randomUUID:newId}});
 return {calls,accepted,notices,opened,busy,ids,list:()=>listDuplicate(p),editor:handleDuplicate,get refresh(){return refresh}};
}
function view(h){return {calls:h.calls.map(x=>({url:x.url,method:x.method,title:x.record.title,length:x.record.title.length,hash:hash(x.record),validation:x.validation})),accepted:h.accepted.map(hash),notices:h.notices,opened:h.opened.map(hash),busy:h.busy,ids:h.ids,refresh:h.refresh};}
function assertCopyModel(p,c){
 assert.equal(c.revision,1);assert.equal(c.status,'draft');assert.equal(c.createdAt,copyStamp);assert.ok(c.id!==p.id);assert.equal(c.catalog.batchId,undefined);
 for(const k of ['mockupIds','remoteId','remoteProductId','remoteVariantIds','remoteMaps','lastSync','syncedAt','syncStatus'])assert.equal(Object.hasOwn(c,k),false,k);
 assert.deepEqual(c.catalog.layouts,p.catalog.layouts);assert.notEqual(c.catalog.layouts,p.catalog.layouts);
 assert.deepEqual(c.catalog.typeSnapshot,p.catalog.typeSnapshot);assert.deepEqual(c.tags,p.tags);assert.equal(c.description,p.description);assert.equal(c.descriptionHtml,p.descriptionHtml);
 const ids=c.catalog.variants.map(x=>x.id);assert.equal(new Set(ids).size,ids.length);
 for(let i=0;i<ids.length;i++){const a=p.catalog.variants[i],b=c.catalog.variants[i];assert.notEqual(a.id,b.id);assert.notEqual(a.sku,b.sku);assert.deepEqual({...b,id:a.id,sku:a.sku},a);}
 for(const [store,override] of Object.entries(p.storeOverrides)){const after=c.storeOverrides[store];assert.deepEqual({...after,prices:override.prices},override);for(let i=0;i<ids.length;i++){const prior=p.catalog.variants[i].id;assert.equal(Object.hasOwn(after.prices,ids[i]),Object.hasOwn(override.prices,prior));if(Object.hasOwn(override.prices,prior))assert.equal(after.prices[ids[i]],override.prices[prior]);assert.equal(Object.hasOwn(after.prices,prior),false);}}
 for(let i=0;i<p.slots.length;i++){assert.notEqual(c.slots[i].id,p.slots[i].id);assert.deepEqual({...c.slots[i],id:p.slots[i].id},p.slots[i]);}
}
function grapheme(p,c){
 assert.ok(c.title.length<=240);assert.ok(c.title.endsWith(suffix));
 const base=c.title.slice(0,-suffix.length),seg=v=>[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(v)].map(s=>s.segment);
 if(p.title.length+suffix.length<=240)assert.equal(base,p.title);
 else{assert.ok(base.endsWith('…'));const prefix=seg(base.slice(0,-1));assert.deepEqual(prefix,seg(p.title).slice(0,prefix.length));assert.ok(prefix.length<seg(p.title).length);}
}
function checkSuccess(h,c,{editor=false}={}){
 assert.equal(h.calls.length,1);assert.deepEqual(h.calls[0].record,plain(c));assert.deepEqual(h.calls[0].validation,{ok:true});assert.deepEqual(h.accepted,[plain(c)]);assert.equal(h.refresh,1);assert.deepEqual(h.notices,[['Đã nhân bản sản phẩm']]);assert.deepEqual(h.opened,editor?[plain(c)]:[]);assert.deepEqual(h.busy,editor?[true,false]:[]);
}
async function catalogCase(name,title,isTarget){
 const p=makeProduct(name,title),before=structuredClone(p),c=canonical(p,name);assertCopyModel(p,c);grapheme(p,c);
 const h=transport(p,name),e=transport(p,name);await h.list();await e.editor();checkSuccess(e,c,{editor:true});
 assert.deepEqual(p,before);assert.equal(h.calls.length,1);assert.deepEqual(h.ids,['copy-'+name]);assert.deepEqual(e.ids,[]);assert.deepEqual(h.busy,[]);assert.deepEqual(h.opened,[]);
 if(h.calls[0].validation.ok)checkSuccess(h,c);
 else{assert.ok(isTarget);assert.deepEqual(h.calls[0].record,plain({...c,title:copyName(p.title)}));assert.ok(h.calls[0].record.title.length>240);assert.deepEqual(h.calls[0].validation,{ok:false,status:400,message:'Invalid title'});assert.deepEqual(h.accepted,[]);assert.equal(h.refresh,0);assert.deepEqual(h.notices,[['Invalid title',{error:true}]]);}
 console.log('DUPLICATE_PROOF '+JSON.stringify({name,kind:isTarget?'target':'catalog-control',sourceTitle:p.title,source:hash(p),canonicalTitle:c.title,canonicalHash:hash(plain(c)),canonicalWithoutTitle:hash(plain({...c,title:''})),list:view(h),editor:view(e),realSharedVariantIds:c.catalog.variants.map(x=>x.id),realSharedSkus:c.catalog.variants.map(x=>x.sku),remappedSlots:c.slots.map(x=>x.id),remappedOverrides:c.storeOverrides}));
 if(isTarget){assert.equal(h.calls[0].record.title,c.title,'catalog list must retain canonical duplicate title');assert.deepEqual(h.calls[0].validation,{ok:true});}
}
for(const [n,title] of [['over-ascii','A'.repeat(231)],['max-ascii','B'.repeat(240)],['max-emoji','🎨'.repeat(120)],['zwj','👨‍👩‍👧‍👦'.repeat(21)],['combining','a\u0301'.repeat(120)]])
 test('catalog list duplicate '+n+' retains bounded shared title',async()=>catalogCase(n,title,true));
test('short, exact fitting limit and Unicode normal catalog copies retain exact title and model',async()=>{
 for(const [n,title] of [['short','Áo QA'],['exact-fit','C'.repeat(240-suffix.length)],['unicode-normal','Lịch 🎨 👨‍👩‍👧‍👦 a\u0301']])await catalogCase(n,title,false);
});
test('legacy catalog-less list branch remains separate, short succeeds and existing long validation stays strict',async()=>{
 for(const [n,title] of [['legacy-short','Áo cũ'],['legacy-long','L'.repeat(240)]]){
  const original=makeProduct(n,title),{catalog,storeOverrides,...p}=original,before=structuredClone(p),h=transport(p,n);validateRecord('products',plain(p));await h.list();assert.deepEqual(p,before);assert.equal(h.calls.length,1);
  const expect=plain({...structuredClone(p),id:'copy-'+n,title:copyName(title),revision:undefined,status:'draft',createdAt:copyStamp,slots:p.slots.map((slot,i)=>({...slot,id:'copy-'+n+'-slot-'+(i+1)}))});
  assert.deepEqual(h.calls[0].record,expect);assert.deepEqual(h.ids,['copy-'+n,'copy-'+n+'-slot-1','copy-'+n+'-slot-2']);
  if(n==='legacy-short'){checkSuccess(h,expect);}else{assert.deepEqual(h.calls[0].validation,{ok:false,status:400,message:'Invalid title'});assert.deepEqual(h.accepted,[]);assert.equal(h.refresh,0);assert.deepEqual(h.notices,[['Invalid title',{error:true}]]);}
  console.log('DUPLICATE_PROOF '+JSON.stringify({name:n,kind:'legacy-control',sourceTitle:title,source:hash(p),list:view(h)}));
 }
});
test('malformed and invalid catalog source and transport rejection keep existing notice and no accepted record',async()=>{
 for(const n of ['malformed','invalid-model','transport-error']){
  const p=makeProduct(n,'QA');if(n==='malformed')p.catalog={version:1};if(n==='invalid-model')p.catalog.variants[0].price=-1;
  const before=structuredClone(p),h=transport(p,n,{fail:n==='transport-error'});await h.list();assert.deepEqual(p,before);assert.equal(h.refresh,0);assert.deepEqual(h.accepted,[]);
  if(n==='malformed'){assert.deepEqual(h.calls,[]);assert.deepEqual(h.notices,[['Catalog đã lưu cần sửa dữ liệu rõ ràng.',{error:true}]]);}
  else if(n==='invalid-model'){assert.deepEqual(h.calls,[]);assert.deepEqual(h.notices,[['Invalid variant price',{error:true}]]);}
  else{assert.equal(h.calls.length,1);assert.deepEqual(h.calls[0].validation,{ok:true});assert.deepEqual(h.notices,[['QA transport refused',{error:true}]]);}
  console.log('DUPLICATE_PROOF '+JSON.stringify({name:n,kind:'error-control',source:hash(p),list:view(h)}));
 }
});
