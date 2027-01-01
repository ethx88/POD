import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,createCatalogProduct,productHasInk,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION,hasCatalogSnapshot,validateCatalogProduct,validateProductType,validateStoreOverrides} from '../shared/catalog.mjs';
import {countCurrentApprovedMockups,isCurrentApprovedMockup,mockupDrawsInk,CURRENT_MOCKUP_RECIPE_REVISION} from '../shared/mockup-readiness.mjs';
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
const originalKinds=['tshirt','sweatshirt','hoodie','mug','tote'];
const otherBack=['pillow','blanket','tumbler','water-bottle','notebook','ornament','cosmetic-pouch','socks','bucket-hat','pet-bowl','guitar-strap','oven-mitt','luggage-strap','book-sleeve','pen-holder','needle-case','wine-tote','tree-skirt','scrunchie','laundry-hamper'];
const frontOnly=['poster','mousepad','phone-case','cap','apron','towel','doormat','coaster','canvas','backpack','calendar','pet-food-mat','garden-kneeling-pad','saddle-cover','dice-tray','burp-cloth','seat-belt-pad','bath-mat','yoga-mat','picnic-blanket','camera-neck-strap','sleep-mask','golf-towel','key-rack','slide-sandals','wall-clock'];
assert.equal(new Set([...originalKinds,...otherBack,...frontOnly]).size,51);assert.deepEqual([...PRODUCT_KINDS].sort(),[...originalKinds,...otherBack,...frontOnly].sort());
const readCat=evalCode(decl(list,'readableCatalog'),'readableCatalog',{hasCatalogSnapshot});
const facts=evalCode(decl(list,'productFacts'),'productFacts',{readableCatalog:readCat,needsCatalogRepair,productHasInk});
const legacyLayers=evalCode(decl(editor,'legacyLayers'),'legacyLayers');
const STATUS_LABEL=evalCode('const '+variable(list,'STATUS_LABEL'),'STATUS_LABEL');
const FRONT='/samples/qa-front.png',BACK='/samples/qa-back.png';
const A='Thiếu artwork',M='Chưa có ảnh mockup duyệt phù hợp hiện tại',P='Giá bán chưa hợp lệ',V='Không có biến thể được bật',R='Catalog đã lưu không hợp lệ. Cần sửa dữ liệu rõ ràng trước khi tiếp tục.';
function legacy(name,kind='tshirt',{front='',back=BACK,price=29,status='draft'}={}) {return {id:'qa-'+name,title:'QA '+name,kind,color:'#ffffff',price,artworkUrl:front,backArtworkUrl:back,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},backPlacement:{x:.25,y:.25,width:.5,height:.5,rotation:0},exportWidth:1800,exportHeight:2400,createdAt:stamp,status,revision:7,sizes:['QA'],tags:['QA'],description:'QA',storeOverrides:{'qa-usd':{title:'QA shop',currency:'USD',prices:{}}}};}
function catalogProduct(name,mode) {const type=createProductType('tshirt','type-'+name,'QA');type.createdAt=type.updatedAt=stamp;type.colors=type.colors.slice(0,1);type.sizes=type.sizes.slice(0,1);type.combinations=type.colors.flatMap(c=>type.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));const p=createCatalogProduct(type,{id:'design-'+name,title:'QA',imageUrl:mode==='front'||mode==='disabled'?FRONT:'',createdAt:stamp},{id:'qa-'+name});p.createdAt=stamp;if(mode==='back'){const l=p.catalog.layouts.find(l=>l.surfaceId==='back');l.artworkUrl=BACK;p.backArtworkUrl=BACK;p.backPlacement=structuredClone(l.placement);p.catalog.selectedSurfaceId='back';}if(mode==='disabled')p.catalog.variants[0].enabled=false;validateRecord('products',plain(p));return p;}
function mockup(p,{view='back',stale=false,wrongOwner=false}={}) {const frozen=structuredClone(p);if(stale)frozen.backArtworkUrl='/samples/qa-stale.png';return {id:'mockup-'+p.id,productId:wrongOwner?'qa-foreign-approval-owner':p.id,imageUrl:'/samples/qa-mockup.png',status:'approved',templateRecipe:{version:2,templateRevision:CURRENT_MOCKUP_RECIPE_REVISION,compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view,...(p.catalog?{surfaceId:view}:{}),product:frozen}};}
function approval(p,m,revision=p.revision){return {productId:p.id,productRevision:revision,mockupIds:[m.id]};}
function actionHarness(products,mockups,approvals,failIds=[]){const before=structuredClone(products),mockBefore=structuredClone(mockups),approvalBefore=structuredClone(approvals);const calls=[],accepted=[],notices=[],busy=[];let refresh=0;
 const state={products,mockups,mockupApprovals:approvals};const approved=evalCode('const '+variable(list,'approved'),'approved',{state,countCurrentApprovedMockups});
 const selectedProducts=evalCode('const '+variable(list,'selectedProducts'),'selectedProducts',{all:products,selected:new Set(products.map(p=>p.id)),needsCatalogRepair});
 async function fetch(url,req){assert.equal(url,'/api/records/products');assert.equal(req.method,'POST');assert.deepEqual(req.headers,{'Content-Type':'application/json'});const record=JSON.parse(req.body);const row={url,method:req.method,record,validation:null};calls.push(row);
  try{validateRecord('products',record,products.find(p=>p.id===record.id));row.validation={ok:true};}catch(e){row.validation={ok:false,status:e.status,message:e.message};return {ok:false,status:e.status,json:async()=>({error:e.message})};}
  if(failIds.includes(record.id))return {ok:false,status:503,json:async()=>({error:'QA transport refused'})};accepted.push(hash(record));return {ok:true,status:200,json:async()=>record};}
 const realApi=evalCode(decl(api,'api'),'api',{fetch}),saveRecord=evalCode('const '+variable(api,'saveRecord'),'saveRecord',{api:realApi});
 const studio={refresh:async()=>{refresh++},notify:(...args)=>notices.push(plain(args))};const changeStatus=evalCode(decl(list,'changeStatus'),'changeStatus',{needsCatalogRepair,studio,productFacts:facts,approved,saveRecord,STATUS_LABEL});
 const bulk=evalCode(decl(list,'markSelectedReady'),'markSelectedReady',{selectedProducts,studio,productFacts:facts,approved,saveRecord,setBulkBusy:value=>busy.push(value)});
 return {approved,changeStatus,bulk,view(){assert.deepEqual(products,before);assert.deepEqual(mockups,mockBefore);assert.deepEqual(approvals,approvalBefore);return {calls,accepted,notices,busy,refresh,selectedIds:selectedProducts.map(p=>p.id)};}};
}
const request=(p,status='ready')=>({url:'/api/records/products',method:'POST',record:plain({...p,status}),validation:{ok:true}});
function assertActions(p,individual,bulk,blockers,{repair=false,fail=false}={}){
 const eligible=!repair&&!blockers.length,expected=eligible?[request(p)]:[],wire=eligible?hash(expected[0].record):null;
 assert.deepEqual(individual.calls,expected);assert.deepEqual(individual.accepted,eligible&&!fail?[wire]:[]);assert.equal(individual.refresh,eligible&&!fail?1:0);assert.deepEqual(individual.busy,[]);
 assert.deepEqual(individual.notices,repair?[['Catalog đã lưu cần sửa dữ liệu rõ ràng.',{error:true}]]:!eligible?[[`Chưa thể sẵn sàng: ${blockers.join(', ')}.`,{error:true}]]:fail?[['QA transport refused',{error:true}]]:[[ `Đã chuyển “${p.title}” sang Sẵn sàng`]]);
 assert.deepEqual(bulk.calls,expected);assert.deepEqual(bulk.accepted,eligible&&!fail?[wire]:[]);assert.equal(bulk.refresh,eligible?1:0);assert.deepEqual(bulk.busy,eligible?[true,false]:[]);
 assert.deepEqual(bulk.notices,repair?[['Các sản phẩm đã chọn đã sẵn sàng hoặc đã đồng bộ.']]:!eligible?[['Các sản phẩm đã chọn chưa đủ artwork, giá và mockup duyệt.',{error:true}]]:fail?[[`Đã cập nhật 0/1. Lỗi: ${p.title}: QA transport refused`,{error:true}]]:[['Đã chuyển 1 sản phẩm sang Sẵn sàng.',null]]);
 assert.deepEqual(individual.selectedIds,repair?[]:[p.id]);assert.deepEqual(bulk.selectedIds,individual.selectedIds);
}
async function caseRun(name,p,{correctable=false,controlInk=false,other=[],mockups=[],approvals,approvedCount=0,repair=false,fail=false,profile}={}){
 if(!repair)validateRecord('products',plain(p));const ink=productHasInk(p);assert.equal(typeof ink,'boolean');if(!correctable)assert.equal(ink,controlInk);else assert.equal(p.artworkUrl,'');
 const actualViews=profile===undefined?null:[...new Set(createProductType(p.kind,'type-'+name,'QA').surfaces.flatMap(s=>s.views))];if(profile!==undefined)assert.equal(actualViews.includes('back'),profile);
 const layers=p.catalog?null:{front:legacyLayers(p,'front'),back:legacyLayers(p,'back')};if(layers){assert.equal(layers.front.length,p.artworkUrl?1:0);assert.equal(layers.back.length,p.backArtworkUrl?1:0);if(layers.back.length)assert.equal(layers.back[0].src,p.backArtworkUrl);}
 const checks=mockups.map(m=>({id:m.id,productId:m.productId,view:m.templateRecipe.view,current:isCurrentApprovedMockup(m,p),ink:mockupDrawsInk(m,p),frozenHash:hash(m.templateRecipe.product)}));const approved=countCurrentApprovedMockups(p,mockups,approvals);assert.equal(approved,approvedCount);
 const expectedBlockers=[...(repair?[R]:[]),...(!ink?[A]:[]),...other];const f=facts(p,approved);assert.deepEqual(f.blockers,expectedBlockers);
 const h=actionHarness([p],mockups,approvals,fail?[p.id]:[]);assert.equal(h.approved(p.id),approved);await h.changeStatus(p,'ready');const a=h.view();const j=actionHarness([p],mockups,approvals,fail?[p.id]:[]);await j.bulk();const b=j.view();assertActions(p,a,b,expectedBlockers,{repair,fail});
 console.log('READINESS_PROOF '+JSON.stringify({name,correctable,controlInk,profile:profile??null,actualViews,source:plain(p),sourceHash:hash(p),layers,checks,approvals:approvals??null,approved,ink,facts:f,individual:a,bulk:b,fail,other,repair}));return {ink,blockers:f.blockers,individual:a,bulk:b};
}
async function profile(kind,back){const p=legacy('profile-'+kind,kind),m=mockup(p);assert.equal(isCurrentApprovedMockup(m,p),true);assert.equal(mockupDrawsInk(m,p),true);return caseRun('profile-'+kind,p,{correctable:back,controlInk:false,profile:back,mockups:[m],approvedCount:1});}
function desired(rows){assert.ok(rows.every(r=>r.ink),'supported legacy back artwork must count as artwork without changing other readiness gates');}
for(const kind of originalKinds)test('legacy back readiness '+kind,async()=>desired([await profile(kind,true)]));
test('all other declared back-view legacy profiles',async()=>{const rows=[];for(const kind of otherBack)rows.push(await profile(kind,true));desired(rows);});
test('all 26 front-only profile controls stay blocked',async()=>{for(const kind of frontOnly)await profile(kind,false);});
test('ordinary legacy and catalog readiness controls',async()=>{
 let p=legacy('front','tshirt',{front:FRONT,back:''});await caseRun('front',p,{controlInk:true,mockups:[mockup(p,{view:'front'})],approvedCount:1});
 p=legacy('both','hoodie',{front:FRONT});await caseRun('both',p,{controlInk:true,mockups:[mockup(p)],approvedCount:1});
 p=legacy('blank','tote',{back:''});await caseRun('blank',p,{other:[M],mockups:[mockup(p)]});
 p=legacy('malformed');p.catalog={version:1};await caseRun('malformed',p,{repair:true,other:[M],mockups:[]});
 for(const mode of ['front','back','blank','disabled']){p=catalogProduct('catalog-'+mode,mode);const view=mode==='back'?'back':'front';await caseRun('catalog-'+mode,p,{controlInk:mode!=='blank',other:mode==='disabled'?[M,V]:mode==='blank'?[M]:[],mockups:[mockup(p,{view})],approvedCount:mode==='front'||mode==='back'?1:0});}
});
test('supported back-only retains missing/stale/owner/price/approval and transport controls',async()=>{
 const rows=[];
 for(const name of ['no-mock','stale','wrong-owner','zero-price','stale-approval','current-approval','transport-error']){
  const p=legacy(name,'tshirt',{price:name==='zero-price'?0:29}),m=mockup(p,{stale:name==='stale',wrongOwner:name==='wrong-owner'});if(name==='wrong-owner'){assert.notEqual(m.productId,p.id);assert.equal(isCurrentApprovedMockup(m,p),false);assert.equal(mockupDrawsInk(m,p),true);}const mks=name==='no-mock'?[]:[m];const ap=name==='stale-approval'?[approval(p,m,p.revision-1)]:name==='current-approval'?[approval(p,m)]:undefined;
  const approvedCount=['no-mock','stale','wrong-owner','stale-approval'].includes(name)?0:1,other=approvedCount===0?[M]:name==='zero-price'?[P]:[];
  const r=await caseRun(name,p,{correctable:true,other,mockups:mks,approvals:ap,approvedCount,fail:name==='transport-error'});if(other.length){assert.deepEqual(r.individual.calls,[]);assert.deepEqual(r.bulk.calls,[]);}rows.push(r);
 }desired(rows);
});
test('mixed bulk and non-ready status controls retain existing outcomes',async()=>{
 const back=legacy('mixed-back','hoodie'),front=legacy('mixed-front','tshirt',{front:FRONT,back:''}),denied=legacy('mixed-denied','tote',{front:FRONT,back:''}),blank=legacy('mixed-blank','poster',{back:''}),zero=legacy('mixed-zero','mug',{price:0}),products=[back,front,denied,blank,zero];for(const p of products)validateRecord('products',plain(p));
 const mocks=[mockup(back),mockup(front,{view:'front'}),mockup(denied,{view:'front'}),mockup(zero)];const h=actionHarness(products,mocks,undefined,[denied.id]);const approved=products.map(p=>h.approved(p.id));assert.deepEqual(approved,[1,1,1,0,1]);const rows=products.map((p,i)=>({id:p.id,ink:productHasInk(p),facts:facts(p,approved[i])}));const fixed=rows[0].ink;assert.equal(rows[4].ink,fixed);assert.deepEqual(rows.map(r=>r.facts.blockers),[fixed?[]:[A],[],[],[A,M],fixed?[P]:[A,P]]);
 await h.bulk();const b=h.view(),eligible=fixed?[back,front,denied]:[front,denied];assert.deepEqual(b.calls,eligible.map(p=>request(p)));assert.deepEqual(b.accepted,eligible.filter(p=>p.id!==denied.id).map(p=>hash(request(p).record)));assert.deepEqual(b.busy,[true,false]);assert.equal(b.refresh,1);assert.deepEqual(b.selectedIds,products.map(p=>p.id));const failures=[...(fixed?[]:[back.title+': '+A]),blank.title+': '+A+', '+M,zero.title+': '+(fixed?P:A+', '+P),denied.title+': QA transport refused'];assert.deepEqual(b.notices,[[`Đã cập nhật ${fixed?2:1}/5. Lỗi: ${failures.join('; ')}`,{error:true}]]);
 const q=legacy('status-control','tshirt',{back:'',status:'ready'}),d=actionHarness([q],[],undefined);await d.changeStatus(q,'draft');const draft=d.view();assert.deepEqual(draft.calls,[request(q,'draft')]);assert.deepEqual(draft.accepted,[hash(request(q,'draft').record)]);assert.equal(draft.refresh,1);assert.deepEqual(draft.notices,[[`Đã chuyển “${q.title}” sang Nháp`]]);
 const s=actionHarness([q],[],undefined);await s.changeStatus(q,'synced');const sync=s.view();assert.deepEqual(sync.calls,[]);assert.deepEqual(sync.accepted,[]);assert.equal(sync.refresh,0);assert.deepEqual(sync.notices,[['Trạng thái đồng bộ được cập nhật từ listing của cửa hàng.',{error:true}]]);
 // Unknown/non-string/missing profile and inherited names must never gain a back view.
 const unknownCases=[['undefined',undefined,false],['null',null,false],['missing-kind',{artworkUrl:'',backArtworkUrl:BACK},false],['unknown-kind',{kind:'qa-unknown-kind',artworkUrl:'',backArtworkUrl:BACK},false],['prototype',{kind:'__proto__',artworkUrl:'',backArtworkUrl:BACK},false],['constructor',{kind:'constructor',artworkUrl:'',backArtworkUrl:BACK},false],['toString',{kind:'toString',artworkUrl:'',backArtworkUrl:BACK},false],['nonstring-kind',{kind:123,artworkUrl:'',backArtworkUrl:BACK},false],['unknown-front',{kind:'qa-unknown-kind',artworkUrl:FRONT,backArtworkUrl:BACK},true],['prototype-front',{kind:'__proto__',artworkUrl:FRONT,backArtworkUrl:BACK},true],['missing-kind-front',{artworkUrl:FRONT,backArtworkUrl:BACK},true]];const unknownControls=unknownCases.map(([name,source,expected])=>{const ink=productHasInk(source);assert.equal(ink,expected,name);return {name,source:source??null,ink};});
 console.log('READINESS_PROOF '+JSON.stringify({name:'mixed',mixed:true,source:products,approved,rows,bulk:b,statusProduct:q,draft,sync,unknownControls}));desired([{ink:fixed}]);
});

// Candidate-only malformed back-source type guard: direct values, no API or status path.
test('legacy declared back profile rejects nonstring back artwork while preserving front',()=>{
 const cases=[['missing',{kind:'tshirt',artworkUrl:''},false],['null',{kind:'tshirt',artworkUrl:'',backArtworkUrl:null},false],['empty',{kind:'tshirt',artworkUrl:'',backArtworkUrl:''},false],['object',{kind:'tshirt',artworkUrl:'',backArtworkUrl:{src:BACK}},false],['number',{kind:'tshirt',artworkUrl:'',backArtworkUrl:123},false],['boolean',{kind:'tshirt',artworkUrl:'',backArtworkUrl:true},false],['valid-string',{kind:'tshirt',artworkUrl:'',backArtworkUrl:BACK},true],['front-preserved',{kind:'tshirt',artworkUrl:FRONT,backArtworkUrl:{src:BACK}},true]];
 const rows=cases.map(([name,source,expected])=>{const before=structuredClone(source);const ink=productHasInk(source);assert.equal(ink,expected,name);assert.deepEqual(source,before);return {name,source,ink};});console.log('BACK_GUARD_PROOF '+JSON.stringify(rows));
});
