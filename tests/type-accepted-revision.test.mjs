import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {createProductType,validateProductType} from '../shared/catalog.mjs';
import {NEW_PRODUCT_PROFILES} from '../shared/product-kinds.mjs';
import {createCalendarLayers} from '../shared/calendar.mjs';
import {fitLayerToSurfaces,resolveSurfaceProjection} from '../shared/print-layout.mjs';

const src=(p,k)=>ts.createSourceFile(p,readFileSync(new URL(p,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,k);
const types=src('../src/pages/ProductTypes.tsx',ts.ScriptKind.TSX),app=src('../src/App.tsx',ts.ScriptKind.TSX),apiSrc=src('../src/lib/api.ts',ts.ScriptKind.TS),server=src('../server/index.mjs',ts.ScriptKind.JS),shared=src('../shared/types.ts',ts.ScriptKind.TS);
function find(root,pred){const a=[];function walk(n){if(pred(n))a.push(n);ts.forEachChild(n,walk);}walk(root);return a;}
function one(root,pred,label){const a=find(root,pred);assert.equal(a.length,1,label);return a[0];}
const variable=(root,name)=>one(root,n=>ts.isVariableDeclaration(n)&&n.name.getText(root)===name,name).getText(root);
const decl=(root,name)=>one(root,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(root).replace(/^export\s+/,'');
const detail=one(types,n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ProductTypeDetail','real detail');
const effects=find(detail,n=>ts.isCallExpression(n)&&n.expression.getText(types)==='useEffect');
assert.deepEqual(effects.map(x=>x.arguments[1].getText(types)),['[source, dirty, saving]','[typeId]']);
assert.deepEqual(find(detail,n=>ts.isVariableDeclaration(n)&&ts.isCallExpression(n.initializer??n)&&n.initializer.expression.getText(types)==='useState').map(n=>n.name.getText(types)),[
 '[draft, setDraft]','[baseRevision, setBaseRevision]','[dirty, setDirty]','[saving, setSaving]','[conflict, setConflict]','[tab, setTab]','[paletteId, setPaletteId]','[previewColorId, setPreviewColorId]','[previewSurfaceId, setPreviewSurfaceId]']);
const typeMount=one(types,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(types)==='ProductTypeDetail','real unkeyed detail mount');
assert.equal(typeMount.getText(types),'<ProductTypeDetail typeId={typeId} onBack={onBack} onOpen={onOpen} onUse={onUse} />');
const appMount=one(app,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(app)==='ProductTypesPage','App route mount');
assert.match(appMount.getText(app),/typeId=\{route\.split\('\/'\)\[2\] \? decodeURIComponent\(route\.split\('\/'\)\[2\]\) : undefined\}/);
const refreshCode=['refreshOrdinalRef','refreshAppliedOrdinalRef','refresh'].map(n=>'const '+variable(app,n)+';').join('\n');
const appStudio=one(app,n=>ts.isVariableDeclaration(n)&&n.name.getText(app)==='studio','studio context binding');
assert.ok(find(appStudio,n=>ts.isShorthandPropertyAssignment(n)&&n.name.text==='refresh').length===1);
const bannerExpr=one(app,n=>ts.isBinaryExpression(n)&&n.left.getText(app)==='error'&&n.right.getText(app).includes('className="error-banner"'),'actual error banner').getText(app);
const serverRevision=one(server,n=>ts.isIfStatement(n)&&n.expression.getText(server)==="collection === 'productTypes'"&&n.getText(server).includes('Product type revision conflict'),'real revisioned record branch').getText(server);
const httpClass=one(server,n=>ts.isClassDeclaration(n)&&n.name?.text==='HttpError','server HttpError').getText(server);
function compile(code,ret,bindings={}){
 const x=ts.transpileModule(code+'\nreturn '+ret+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React},reportDiagnostics:true});
 assert.deepEqual(x.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
 return Function(...Object.keys(bindings),x.outputText)(...Object.values(bindings));
}
const React={Fragment:Symbol('Fragment'),createElement:(type,props,...children)=>({type,props:{...(props??{}),children}})};
const widgets=Object.fromEntries(['AlertTriangle','Archive','ArrowLeft','Check','Copy','Save','Sparkles','Tag','Palette','Grid3X3','Ruler','Layers3','Empty','InfoTab','OptionsTab','PricingTab','SurfacesTab','MockupsTab','ProductPreview','CloudOff'].map(n=>[n,Symbol(n)]));
const nodes=x=>Array.isArray(x)?x.flatMap(nodes):x&&typeof x==='object'&&'type'in x?[x,...nodes(x.props.children)]:[];
const text=x=>Array.isArray(x)?x.map(text).join(''):x&&typeof x==='object'&&'type'in x?text(x.props.children):typeof x==='string'||typeof x==='number'?String(x):'';
function pick(x,pred,label){const a=nodes(x).filter(pred);assert.equal(a.length,1,label);return a[0];}
const EMPTY_STATE=compile('const '+variable(apiSrc,'EMPTY_STATE'),'EMPTY_STATE');
const labels=compile('const '+variable(shared,'PRODUCT_LABELS'),'PRODUCT_LABELS',{NEW_PRODUCT_PROFILES});
const detailCode=[...['TABS','PALETTES','SAMPLE_PLACEMENT','SAMPLE_ARTWORK','STRAP_SAMPLE','clone'].map(n=>'const '+variable(types,n)+';'),...['surfaceView','typePreviewCatalog','validation','ProductTypeDetail'].map(n=>decl(types,n))].join('\n');
const revContract=compile(httpClass+'\nfunction revise(record,existing,body,Date){const collection="productTypes";'+serverRevision+';return record;}','revise');
const clone=x=>structuredClone(x),json=x=>JSON.stringify(x),digest=x=>createHash('sha256').update(json(x)).digest('hex');
const stamp='2027-01-03T00:00:00.000Z',updated=rev=>'2027-01-03T00:00:'+String(rev).padStart(2,'0')+'.000Z';
function model(id,rev,title){
 const p=createProductType('tshirt',id,title);
 p.revision=rev;p.createdAt=stamp;p.updatedAt=updated(rev);p.sizes=p.sizes.map((s,i)=>({...s,cost:4+i,price:18+i}));
 p.description='QA giữ nguyên';p.colors=p.colors.slice(0,2);p.sizes=p.sizes.slice(0,2);p.combinations=p.colors.flatMap(c=>p.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 validateProductType(p);return p;
}
const A=(r=7,t='A stored')=>model('qa-a',r,t),B=(r=2,t='B stored')=>model('qa-b',r,t);
const aid='qa-a',bid='qa-b',NET='QA network failure',HTTP='QA unavailable',ERR='QA save rejected',CONFLICT='Mẫu đã được thay đổi ở nơi khác. Bản nháp của bạn vẫn được giữ để đối chiếu.';
const okToast='Đã lưu mẫu sản phẩm',laterToast='Đã lưu bản trước. Thay đổi mới vẫn chưa được lưu.';
const order=['draft','baseRevision','dirty','saving','conflict','tab','paletteId','previewColorId','previewSurfaceId'];
const actions={
 edit:(title)=>({kind:'edit',title,e:['adopt-']}),
 editPending:(title)=>({kind:'edit',title,e:[]}),
 save:()=>({kind:'save',e:['adopt-']}),
 post:(e=[],reject=false)=>({kind:'post',e,reject}),
 auto:(result,snap='ledger',e=['adopt+'])=>({kind:'auto',result,snap,e}),
 poll:(result,snap,e=['adopt+'],retry=false)=>({kind:'poll',result,snap,e,retry}),
 switch:(id,e=['adopt+','owner+'])=>({kind:'switch',id,e}),
 external:(record)=>({kind:'external',record,e:[]}),
 reload:()=>({kind:'reload',e:['adopt+']}),
 tab:(value)=>({kind:'tab',value,e:[]})
};
const {edit,editPending,save,post,auto,poll,switch:changeOwner,external,reload,tab}=actions;
const cases=[];
const add=(name,initial,steps,bad=false,id=aid)=>cases.push({name,initial,steps,bad,id});
const normalSave=(result,snap='ledger',e=['adopt?'])=>[edit('A edited'),save(),post(),auto(result,snap,e)];
add('save-network-failure-next-save',[A(),B()],[...normalSave('network'),edit('A second edit'),save(),post({old:['adopt-'],desired:[]}),auto('success','ledger',{old:[],desired:['adopt+']})],true);
add('save-http-failure',[A(),B()],normalSave('http'),true);
add('save-observable-abort',[A(),B()],normalSave('abort'),true);
add('save-stale-success',[A(),B()],normalSave('success',[A(),B()]),true);
add('save-equal-success',[A(),B()],normalSave('success','ledger',['adopt+']));
add('save-newer-success',[A(),B()],[edit('A edited'),save(),post(),external(A(9,'A external')),auto('success','ledger',['adopt+'])]);
add('save-post-failure',[A(),B()],[edit('A edited'),save(),post(['adopt-'],true)]);
add('clean-lower-poll',[A(8,'A accepted'),B()],[poll('success',[A(),B()],['adopt?'])],true);
add('clean-lower-then-newer',[A(8,'A accepted'),B()],[poll('success',[A(),B()],['adopt?']),poll('success',[A(9,'A newer'),B()])],true);
add('clean-equal-poll',[A(8,'A accepted'),B()],[poll('success',[A(8,'A equal'),B()])]);
add('clean-newer-poll',[A(8,'A accepted'),B()],[poll('success',[A(9,'A newer'),B()])]);
add('dirty-lower-poll',[A(8,'A accepted'),B()],[edit('A local draft'),poll('success',[A(),B()],['adopt-'])]);
add('dirty-newer-poll',[A(8,'A accepted'),B()],[edit('A local draft'),poll('success',[A(9,'A newer'),B()],['adopt-'])]);
add('edit-during-post',[A(),B()],[edit('A edited'),save(),editPending('A later POST'),post(),auto('success','ledger',['adopt-']),save(),post(),auto('success','ledger',['adopt+'])]);
add('edit-during-get',[A(),B()],[edit('A edited'),save(),post(),editPending('A later GET'),auto('network','ledger',['adopt-']),save(),post(),auto('success','ledger',['adopt+'])]);
add('saving-poll-lower',[A(8,'A accepted'),B()],[edit('A edited'),save(),poll('success',[A(),B()],['adopt-']),post(),auto('success','ledger',['adopt+'])]);
add('owner-lower-revision',[A(8,'A accepted'),B()],[tab('pricing'),changeOwner(bid)]);
add('owner-switch-missing-then-load',[A(8,'A accepted')],[tab('pricing'),changeOwner(bid,['adopt-','owner+']),external(B()),poll('success','ledger',['adopt+'])]);
add('same-owner-disappear-reappear-lower',[A(8,'A accepted'),B()],[poll('success',[B()],['adopt-']),poll('success',[A(),B()],['adopt?'])],true);
add('return-to-owner-lower',[A(8,'A accepted'),B()],[changeOwner(bid),poll('success',[A(),B()]),changeOwner(aid)]);
add('old-ack-after-switch',[A(),B()],[edit('A edited'),save(),changeOwner(bid,['adopt-','owner+','adopt-']),post(['adopt+'])]);
add('explicit-conflict-reload-lower',[A(8,'A accepted'),B()],[edit('A local draft'),poll('success',[A(),B()],['adopt-']),external(A(9,'A external')),save(),post(['adopt-']),reload()]);
add('ordinary-network-retry',[A(8,'A accepted'),B()],[poll('network','ledger',[]),poll('success',[A(9,'A newer'),B()],['adopt+'],true)]);
add('ordinary-poll-abort',[A(8,'A accepted'),B()],[poll('signal-abort','ledger',[])]);
const caseNames=cases.map(c=>c.name);assert.equal(new Set(caseNames).size,24);
const eff=(step,desired)=>Array.isArray(step.e)?step.e:step.e[desired?'desired':'old'];
function registry(){const records=new Map();return {id(p){if(p==null)return null;const h=digest(p);if(records.has(h))assert.deepEqual(records.get(h),p);else records.set(h,clone(p));return h;},rows(){return [...records].sort((a,b)=>a[0].localeCompare(b[0]));}};}
function makeState(reg,draft,baseRevision){return {draft,baseRevision,dirty:false,saving:false,conflict:false,tab:'info',paletteId:'essentials',previewColorId:'',previewSurfaceId:''};}
function initialApp(c){return {state:{...clone(EMPTY_STATE),productTypes:clone(c.initial)},error:'',loading:false};}
const ledger0=c=>new Map(c.initial.map(p=>[p.id,clone(p)]));
function view(reg,owner,S,refs,App,wire){
 const src=App.state.productTypes.find(p=>p.id===owner);
 return {owner,draft:reg.id(S.draft),source:reg.id(src),base:S.baseRevision,dirty:S.dirty,saving:S.saving,savingRef:refs.saving,gen:refs.gen,active:refs.active,conflict:S.conflict,tab:S.tab,
  cache:App.state.productTypes.map(p=>reg.id(p)),appHash:digest(App.state),error:App.error,loading:App.loading,title:S.draft?.title??null,
  indicator:S.draft?(S.saving?'Đang lưu...':S.dirty?'Có thay đổi chưa lưu':'Đã lưu revision '+S.baseRevision):null,
  saveDisabled:S.draft?!S.dirty||S.saving:null,conflictVisible:!!(S.draft&&S.conflict),empty:!S.draft,banner:App.error?App.error+'Thử lại':null,wireCount:wire.length};
}
function expected(c,desired,reg){
 let owner=c.id,App=initialApp(c),S=makeState(reg,clone(c.initial.find(p=>p.id===owner)??null),c.initial.find(p=>p.id===owner)?.revision??0);
 const refs={saving:false,gen:0,active:owner},ledger=ledger0(c),wire=[],accepted=[],notices=[],steps=[];
 let submitted=null,pendingGet=false;
 function snapshot(name,act,apply){
  const writes=[],appWrites=[],effects=[],newWire=[],newAccepted=[],newNotices=[];let origin=name;
  function set(k,v){const old=S[k];S[k]=v;writes.push([origin,k,k==='draft'?reg.id(v):v,Object.is(v,old)]);}
  function appSet(k,v){App[k]=v;appWrites.push([k,k==='state'?digest(v):v]);}
  function toast(msg,opt=null){const row=[msg,opt];notices.push(row);newNotices.push(row);}
  function request(method,body=null,signal=false){const r={index:wire.length,url:method==='GET'?'/api/state':'/api/records/productTypes',method,headers:method==='GET'?null:{'Content-Type':'application/json'},body:body===null?null:json(body),signal};wire.push(r);newWire.push(r);}
  function startSave(){assert.ok(S.draft&&S.dirty&&!refs.saving);refs.saving=true;submitted={id:S.draft.id,generation:refs.gen,body:{...S.draft,revision:S.baseRevision}};set('saving',true);request('POST',submitted.body);}
  function stopSave(){refs.saving=false;set('saving',false);submitted=null;}
  function endSave(){const still=refs.gen===submitted.generation;set('dirty',!still);toast(still?okToast:laterToast);stopSave();}
  function get(result,snap,associated){
   if(result==='success'){const list=snap==='ledger'?[...ledger.values()]:snap;appSet('state',{...clone(EMPTY_STATE),productTypes:clone(list)});appSet('error','');}
   else if(result==='network')appSet('error',NET);
   else if(result==='http')appSet('error',HTTP);
   else assert.ok(['abort','signal-abort'].includes(result));
   appSet('loading',false);
   if(associated){pendingGet=false;assert.ok(submitted);endSave();}
  }
  if(act.kind==='edit'){refs.gen++;set('draft',{...S.draft,title:act.title});set('dirty',true);}
  else if(act.kind==='save')startSave();
  else if(act.kind==='post'){
   const old=ledger.get(submitted.id),body=submitted.body;
   if(act.reject||body.revision!==old.revision){if(!act.reject)set('conflict',true);toast(act.reject?ERR:CONFLICT,{error:true});stopSave();}
   else{
    const saved={...clone(body),revision:old.revision+1,createdAt:old.createdAt,updatedAt:updated(old.revision+1)};validateProductType(saved);ledger.set(saved.id,saved);
    const row=[saved.id,saved.revision,reg.id(saved)];accepted.push(row);newAccepted.push(row);
    if(owner!==submitted.id)stopSave();
    else{
     const changed=refs.gen!==submitted.generation;set('draft',changed&&S.draft?.id===submitted.id?{...S.draft,revision:saved.revision}:clone(saved));
     set('baseRevision',saved.revision);set('dirty',true);set('conflict',false);pendingGet=true;request('GET');
    }
   }
  }
  else if(act.kind==='auto'){if(pendingGet)get(act.result,act.snap,true);}
  else if(act.kind==='poll'){request('GET',null,act.result==='signal-abort');get(act.result,act.snap,false);}
  else if(act.kind==='switch'){owner=act.id;refs.active=owner;}
  else if(act.kind==='external')ledger.set(act.record.id,clone(act.record));
  else if(act.kind==='reload'){const source=App.state.productTypes.find(p=>p.id===owner);if(source){refs.gen++;set('draft',clone(source));set('baseRevision',source.revision);set('dirty',false);}set('conflict',false);}
  else if(act.kind==='tab')set('tab',act.value);
  else assert.equal(act.kind,'mount');
  // Each render/effect outcome is explicitly scheduled by this independent table;
  // no decision is obtained from the production effect or observed result.
  for(const item of apply){
   origin=item.startsWith('adopt')?'adopt':'owner';effects.push(origin);
   const source=App.state.productTypes.find(x=>x.id===owner);
   if(origin==='adopt'&&(item==='adopt+'||(item==='adopt?'&&!desired))){assert.ok(source);set('draft',clone(source));set('baseRevision',source.revision);}
   else if(item==='owner+'){refs.gen++;set('draft',source?clone(source):null);set('baseRevision',source?.revision??0);set('dirty',false);set('tab','info');}
  }
  steps.push({name,kind:act.kind,writes,appWrites,effects,wire:newWire,accepted:newAccepted,notices:newNotices,view:view(reg,owner,S,refs,App,wire)});
 }
 snapshot('mount',{kind:'mount'},['adopt+','owner-']);
 c.steps.forEach((s,i)=>snapshot('step-'+(i+1),s,eff(s,desired)));
 assert.equal(submitted,null);assert.equal(pendingGet,false);
 return {steps,wire,accepted,notices,finalLedger:[...ledger.values()].map(p=>reg.id(p))};
}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function drain(){for(let i=0;i<80;i++)await Promise.resolve();}
async function actual(c,reg){
 let owner=c.id,App=initialApp(c),S={},cursor=0,refCursor=0,effCursor=0,callbackCursor=0,queue=[],slots=[],callbacks=[],oldDeps=[],scheduled=[],force=true,tree;
 const ledger=ledger0(c),wire=[],requests=[],accepted=[],notices=[],steps=[],refNames=['saving','gen','active'];
 let origin='mount',writes=[],appWrites=[],effectCalls=[],newWire=[],newAccepted=[],newNotices=[];
 const refs={},identity=(k,v)=>k==='draft'?reg.id(v):v;
 const set=(k,v)=>{queue.push({k,v,origin});};
 const useState=init=>{const k=order[cursor++];assert.ok(k);if(!Object.hasOwn(S,k))S[k]=typeof init==='function'?init():init;return [S[k],v=>set(k,v)];};
 const useRef=init=>{const k=refNames[refCursor++];assert.ok(k);if(!refs[k])refs[k]={current:init};return refs[k];};
 const useCallback=(fn,deps)=>{assert.deepEqual(deps,[]);const idx=callbackCursor++;callbacks[idx]??=fn;return callbacks[idx];};
 const useEffect=(fn,deps)=>{
  const i=effCursor++;assert.ok(i<2);const old=oldDeps[i];if(!old||old.length!==deps.length||deps.some((v,j)=>!Object.is(v,old[j])))scheduled.push({i,fn});
  oldDeps[i]=deps;
 };
 const appSet=(k,v)=>{const old=App[k];App[k]=v;appWrites.push([k,k==='state'?digest(v):v]);if(!Object.is(old,v))force=true;};
 const fetch=(url,options)=>{
  const method=url==='/api/state'?'GET':url==='/api/records/productTypes'?'POST':null;assert.ok(method);assert.equal(options.method,method);
  assert.deepEqual(options.headers,method==='GET'?undefined:{'Content-Type':'application/json'});
  assert.equal(typeof options.body,method==='GET'?'undefined':'string');
  const d=deferred(),r={index:wire.length,url,method,headers:options.headers??null,body:options.body??null,signal:!!options.signal};
  wire.push(r);newWire.push(r);requests.push({...r,d,signalObject:options.signal,finished:false});return d.promise;
 };
 const api=compile(decl(apiSrc,'api'),'api',{fetch}),saveRecord=compile('const '+variable(apiSrc,'saveRecord'),'saveRecord',{api});
 const refresh=compile(refreshCode,'refresh',{api,EMPTY_STATE,setState:v=>appSet('state',v),setError:v=>appSet('error',v),setLoading:v=>appSet('loading',v),useCallback:(f,d)=>{assert.deepEqual(d,[]);return f;},useRef:x=>({current:x})});
 const studio={get state(){return App.state;},refresh,notify:(message,options)=>{const row=[message,options??null];notices.push(row);newNotices.push(row);}};
 const render=compile(detailCode,'ProductTypeDetail',{React,...widgets,PRODUCT_LABELS:labels,createCalendarLayers,fitLayerToSurfaces,resolveSurfaceProjection,useState,useRef,useCallback,useEffect,useStudio:()=>studio,saveRecord});
 const props=()=>({typeId:owner,onBack:()=>assert.fail('no Back'),onOpen:()=>assert.fail('no Open'),onUse:()=>assert.fail('no Use')});
 function settle(){
  for(let i=0;i<20;i++){
   const pending=queue;queue=[];let update=force;force=false;
   for(const q of pending){const before=S[q.k],v=typeof q.v==='function'?q.v(before):q.v;writes.push([q.origin,q.k,identity(q.k,v),Object.is(v,before)]);S[q.k]=v;if(!Object.is(v,before))update=true;}
   if(!update){assert.equal(queue.length,0);return;}
   cursor=refCursor=effCursor=callbackCursor=0;scheduled=[];tree=render(props());assert.equal(cursor,9);assert.equal(refCursor,3);assert.equal(effCursor,2);assert.equal(callbackCursor,1);
   for(const effect of scheduled){const saved=origin;origin=effect.i===0?'adopt':'owner';effectCalls.push(origin);assert.equal(effect.fn(),undefined);origin=saved;}
  }
  assert.fail('bounded synthetic render/effect settlement');
 }
 function nextPending(method){return requests.find(r=>r.method===method&&!r.finished);}
 function respond(r,value,status=200){r.finished=true;r.d.resolve({ok:status>=200&&status<300,status,json:async()=>clone(value)});}
 function finishPost(reject){
  const r=nextPending('POST');assert.ok(r);const body=JSON.parse(r.body),old=ledger.get(body.id);assert.ok(old);
  if(reject){respond(r,{error:ERR},400);return;}
  class Clock {toISOString(){return updated(old.revision+1);}}
  try{
   const saved=revContract(clone(body),old,body,Clock);validateProductType(saved);ledger.set(saved.id,saved);
   const a=[saved.id,saved.revision,reg.id(saved)];accepted.push(a);newAccepted.push(a);respond(r,saved);
  }catch(error){assert.equal(error.status,409);assert.equal(error.message,'Product type revision conflict');respond(r,{error:error.message},409);}
 }
 function finishGet(result,snap,controller){
  const r=nextPending('GET');assert.ok(r);
  if(result==='success'){respond(r,{productTypes:clone(snap==='ledger'?[...ledger.values()]:snap)});}
  else if(result==='http')respond(r,{error:HTTP},503);
  else if(result==='network'){r.finished=true;r.d.reject(Error(NET));}
  else{if(controller){controller.abort();assert.strictEqual(r.signalObject,controller.signal);assert.ok(r.signalObject.aborted);}else assert.equal(r.signalObject,undefined);
   r.finished=true;r.d.reject(new DOMException('QA observable abort','AbortError'));}
 }
 const button=pred=>pick(tree,x=>x.type==='button'&&pred(x),'actual detail button');
 const banner=()=>compile('','('+bannerExpr+')',{React,...widgets,error:App.error,refresh});
 function currentView(){
  const result=view(reg,owner,S,{saving:refs.saving.current,gen:refs.gen.current,active:refs.active.current},App,wire);
  if(S.draft){
   const title=pick(tree,x=>x.type==='input'&&x.props.className==='pt-title-input','actual title');
   assert.equal(title.props.value,result.title);assert.equal(title.props['aria-label'],'Tên mẫu');
   assert.equal(text(pick(tree,x=>x.props.className==='pt-save-state','actual save indicator')),result.indicator);
   assert.equal(button(x=>x.props.className==='button primary').props.disabled,result.saveDisabled);
   assert.equal(nodes(tree).some(x=>x.props.className==='pt-conflict'),result.conflictVisible);
   const preview=pick(tree,x=>x.type===widgets.ProductPreview,'actual preview prop');
   assert.strictEqual(preview.props.catalog.typeSnapshot,S.draft);assert.equal(preview.props.catalog.typeRevision,S.draft.revision);
  }else assert.equal(tree.type,widgets.Empty);
  assert.equal(App.error?text(banner()):banner()||null,result.banner);
  return result;
 }
 async function run(name,act){
  origin=name;writes=[];appWrites=[];effectCalls=[];newWire=[];newAccepted=[];newNotices=[];
  if(act.kind==='edit')pick(tree,x=>x.type==='input'&&x.props.className==='pt-title-input','actual title edit').props.onChange({target:{value:act.title}});
  else if(act.kind==='save'){const b=button(x=>x.props.className==='button primary');assert.equal(b.props.disabled,false);assert.equal(b.props.onClick(),undefined);assert.ok(nextPending('POST'));}
  else if(act.kind==='post')finishPost(act.reject);
  else if(act.kind==='auto'){if(nextPending('GET'))finishGet(act.result,act.snap);}
  else if(act.kind==='poll'){
   if(act.result==='signal-abort'){const controller=new AbortController();const p=refresh(controller.signal);finishGet(act.result,act.snap,controller);assert.equal(await p,undefined);}
   else {if(act.retry){const b=pick(banner(),x=>x.type==='button'&&text(x)==='Thử lại','actual retry');assert.equal(b.props.onClick(),undefined);}else void refresh();finishGet(act.result,act.snap);}
  }
  else if(act.kind==='switch'){owner=act.id;force=true;}
  else if(act.kind==='external')ledger.set(act.record.id,clone(act.record));
  else if(act.kind==='reload'){assert.ok(S.conflict);button(x=>x.props.className==='button small danger-outline').props.onClick();}
  else if(act.kind==='tab')button(x=>text(x)==='Giá').props.onClick();
  else assert.equal(act.kind,'mount');
  await drain();settle();
  steps.push({name,kind:act.kind,writes,appWrites,effects:effectCalls,wire:newWire,accepted:newAccepted,notices:newNotices,view:currentView()});
 }
 await run('mount',{kind:'mount'});for(let i=0;i<c.steps.length;i++)await run('step-'+(i+1),c.steps[i]);
 assert.ok(requests.every(r=>r.finished));assert.equal(refs.saving.current,false);
 return {steps,wire,accepted,notices,finalLedger:[...ledger.values()].map(p=>reg.id(p))};
}
for(const c of cases)test('type accepted revision '+c.name,async()=>{
 const reg=registry(),old=expected(c,false,reg),desired=expected(c,true,reg),got=await actual(c,reg);
 if(!c.bad)assert.deepEqual(old,desired,'literal expected control');
 const matchesOld=isDeepStrictEqual(got,old),matchesDesired=isDeepStrictEqual(got,desired);
 if(!matchesOld&&!matchesDesired){const i=got.steps.findIndex((p,j)=>!isDeepStrictEqual(p,old.steps[j])&&!isDeepStrictEqual(p,desired.steps[j]));assert.fail('unplanned full phase '+c.name+' '+i+' '+json({got:got.steps[i],old:old.steps[i],desired:desired.steps[i]}));}
 console.log('TYPE_REVISION_PROOF '+json({name:c.name,bad:c.bad,initial:c.initial,actions:c.steps,models:reg.rows(),old,desired,actual:got}));
 assert.equal(matchesDesired,true,'older same-owner source must not replace accepted revision: '+c.name);
});
