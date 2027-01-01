import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,createCatalogProduct,duplicateCatalogProduct,hasCatalogSnapshot,validateCatalogProduct,validateProductType,validateStoreOverrides} from '../shared/catalog.mjs';
import * as sharedCatalog from '../shared/catalog.mjs';
import {PRODUCT_KINDS} from '../shared/product-kinds.mjs';
const src=(path,kind)=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,kind);
const list=src('../src/pages/Products.tsx',ts.ScriptKind.TSX),editor=src('../src/editor/ProductEditor.tsx',ts.ScriptKind.TSX),app=src('../src/App.tsx',ts.ScriptKind.TSX),api=src('../src/lib/api.ts',ts.ScriptKind.TS);
const home=src('../src/pages/Home.tsx',ts.ScriptKind.TSX);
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
// Exact real callbacks. Deterministic entropy/time and transport boundary only; never mount UI or a server.
const callerNames=['list','editor','home'];
function transport(p,n,caller,{fail=false}={}) {
 const calls=[],accepted=[],notices=[],opened=[],busy=[],ids=[];let refresh=0;
 const newId=evalCode('const '+variable(api,'newId'),'newId',{crypto:{randomUUID(){const id=ids.length?'copy-'+n+'-slot-'+ids.length:'copy-'+n;ids.push(id);return id;}}});
 class FixedDate extends Date {constructor(...args){super(...(args.length?args:[copyStamp]));}}
 async function fetch(url,req){assert.equal(url,'/api/records/products');assert.equal(req.method,'POST');assert.deepEqual(req.headers,{'Content-Type':'application/json'});const record=JSON.parse(req.body);const row={url,method:req.method,record,validation:null};calls.push(row);
  try{validateRecord('products',record);row.validation={ok:true};}
  catch(e){row.validation={ok:false,status:e.status,message:e.message};return {ok:false,status:e.status,json:async()=>({error:e.message})};}
  if(fail)return {ok:false,status:503,json:async()=>({error:'QA transport refused'})};
  accepted.push(record);return {ok:true,status:200,json:async()=>record};
 }
 const realApi=evalCode(decl(api,'api'),'api',{fetch}),saveRecord=evalCode('const '+variable(api,'saveRecord'),'saveRecord',{api:realApi});
 const notify=(...args)=>notices.push(args),studio={refresh:async()=>{refresh++},notify};
 // The same actual source-export is injected if introduced; absent on baseline. Never synthesize a replacement helper.
 const duplicateProductTitle=sharedCatalog.duplicateProductTitle;
 const shared=(product,options)=>{assert.equal(product,p);assert.equal(options,undefined);return duplicateCatalogProduct(product,{id:'copy-'+n,now:copyStamp});};
 const appCallback=evalCode('const result = '+editorAttr+';','result',{saveRecord,refresh:studio.refresh,notify,openEditor:x=>opened.push(plain(x))});
 let run;
 if(caller==='list') {const fn=evalCode(decl(list,'duplicate'),'duplicate',{needsCatalogRepair,studio,saveRecord,duplicateCatalogProduct,newId,now:()=>copyStamp,copyName,duplicateProductTitle});run=()=>fn(p);}
 else if(caller==='editor'){run=evalCode(decl(editor,'handleDuplicate'),'handleDuplicate',{draft:p,setBusy:x=>busy.push(x),duplicateCatalogProduct:shared,duplicateProductTitle,onDuplicate:appCallback,onNotify:notify,crypto:{randomUUID:newId},Date:FixedDate});}
 else {assert.equal(caller,'home');const fn=evalCode(decl(home,'duplicate'),'duplicate',{studio,saveRecord,duplicateCatalogProduct:shared,newId,now:()=>copyStamp,copyName,duplicateProductTitle});run=()=>fn(p);}
 return {run,view:()=>({calls,accepted:accepted.map(hash),notices,opened:opened.map(hash),busy,ids,refresh})};
}
function makeLegacy(p,slotsMode){
 const {catalog,storeOverrides,...legacy}=structuredClone(p);legacy.revision=7;legacy.sizes=['S','M'];legacy.backArtworkUrl='/samples/qa-back.png';legacy.backPlacement={x:.25,y:.25,width:.5,height:.5,rotation:0};legacy.storeOverrides={'qa-usd':{currency:'USD',title:'QA USD',prices:{}}};
 if(slotsMode==='empty')legacy.slots=[];if(slotsMode==='absent')delete legacy.slots;
 validateRecord('products',plain(legacy));return legacy;
}
function expectedLegacy(p,n,caller,title){
 if(caller==='list')return plain({...structuredClone(p),id:'copy-'+n,title,revision:undefined,status:'draft',createdAt:copyStamp,slots:p.slots?.map((slot,i)=>({...slot,id:'copy-'+n+'-slot-'+(i+1)}))??[]});
 return plain({...p,id:'copy-'+n,title,status:'draft',createdAt:copyStamp});
}
function assertOutcome(h,expected,caller,n,{isCatalog,fail,why}){
 assert.equal(h.calls.length,1);const row=h.calls[0];assert.equal(row.url,'/api/records/products');assert.equal(row.method,'POST');assert.deepEqual(row.record,expected);
 const accepted=!why&&!fail,wireHash=hash(row.record),ids=isCatalog?(caller==='list'?['copy-'+n]:[]):caller==='list'?['copy-'+n,...(expected.slots||[]).map(s=>s.id)]:['copy-'+n];
 assert.deepEqual(h.ids,ids);assert.deepEqual(h.busy,caller==='editor'?[true,false]:[]);
 assert.equal(h.refresh,accepted?1:0);assert.deepEqual(h.accepted,accepted?[wireHash]:[]);assert.deepEqual(h.opened,accepted&&caller==='editor'?[wireHash]:[]);
 assert.deepEqual(row.validation,why?{ok:false,status:400,message:why}:{ok:true});
 assert.deepEqual(h.notices,accepted?[['Đã nhân bản sản phẩm']]:[[why||'QA transport refused',{error:true}]]);
}
async function caseRun(n,title,bounded,{target=false,isCatalog=false,slotsMode,fail=false,invalidPrice=false}={}){
 const original=makeProduct(n,title),c=canonical(original,n);assert.equal(c.title,bounded,'independent literal title oracle agrees with unchanged shared catalog');
 const p=isCatalog?original:makeLegacy(original,slotsMode);if(invalidPrice)p.price=-1;else validateRecord('products',plain(p));
 const before=structuredClone(p),views={},expectedHashes={};
 for(const caller of callerNames){
  const h=transport(p,n,caller,{fail});await h.run();const v=h.view();views[caller]=v;assert.deepEqual(p,before,caller+' source untouched');assert.equal(v.calls.length,1);
  const actualTitle=v.calls[0].record.title,oldTitle=title+suffix;assert.ok(actualTitle===bounded||(target&&actualTitle===oldTitle),caller+' title exact expected old/new only');
  const expected=isCatalog?plain(c):expectedLegacy(p,n,caller,actualTitle),why=invalidPrice?'Invalid price':actualTitle.length>240?'Invalid title':null;
  assertOutcome(v,expected,caller,n,{isCatalog,fail,why});
  expectedHashes[caller]=hash(isCatalog?plain(c):expectedLegacy(p,n,caller,bounded));
 }
 console.log('LEGACY_TITLE_PROOF '+JSON.stringify({name:n,target,isCatalog,source:p,sourceHash:hash(p),bounded,expectedHashes,views}));
 if(target){assert.deepEqual(callerNames.map(k=>views[k].calls[0].record.title),[bounded,bounded,bounded],'legacy product callers must all retain canonical bounded copy title');for(const k of callerNames)assert.deepEqual(views[k].calls[0].validation,{ok:true});}
}
// Explicit UTF-16/whole-grapheme expected strings, not a reproduced shortening implementation.
for(const [n,title,bounded] of [['over-ascii','A'.repeat(231),'A'.repeat(229)+'…'+suffix],['max-ascii','B'.repeat(240),'B'.repeat(229)+'…'+suffix],['max-emoji','🎨'.repeat(120),'🎨'.repeat(114)+'…'+suffix],['zwj','👨‍👩‍👧‍👦'.repeat(21),'👨‍👩‍👧‍👦'.repeat(20)+'…'+suffix],['combining','a\u0301'.repeat(120),'a\u0301'.repeat(114)+'…'+suffix]]) test('legacy product duplicate '+n+' has bounded title across three callers',async()=>caseRun(n,title,bounded,{target:true}));
test('legacy ordinary/exact-fitting titles and slot shapes unchanged',async()=>{
 for(const [n,title,slotsMode] of [['short','Áo cũ'],['exact-fit','C'.repeat(230)],['unicode-normal','Lịch 🎨 👨‍👩‍👧‍👦 a\u0301'],['empty-slots','Áo cũ trống','empty'],['absent-slots','Áo cũ vắng','absent']])await caseRun(n,title,title+suffix,{slotsMode});
});
test('catalog copy remains canonical for all three product callers',async()=>{
 await caseRun('catalog-short','Áo QA','Áo QA'+suffix,{isCatalog:true});await caseRun('catalog-long','Á'.repeat(240),'Á'.repeat(229)+'…'+suffix,{isCatalog:true});
});
test('legacy transport and non-title validation rejection stay strict',async()=>{
 await caseRun('transport-error','QA','QA'+suffix,{fail:true});await caseRun('invalid-price','QA','QA'+suffix,{invalidPrice:true});
});
