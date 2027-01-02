import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {hasCatalogSnapshot} from '../shared/catalog.mjs';

const src=(path,kind)=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,kind);
const apiSource=src('../src/lib/api.ts',ts.ScriptKind.TS),app=src('../src/App.tsx',ts.ScriptKind.TSX);
function find(root,pred){const out=[];function visit(n){if(pred(n))out.push(n);ts.forEachChild(n,visit)}visit(root);return out}
function one(root,pred,name){const out=find(root,pred);assert.equal(out.length,1,name);return out[0]}
function variable(root,name){return one(root,n=>ts.isVariableDeclaration(n)&&n.name.getText(root)===name,name)}
function decl(root,name){return one(root,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(root).replace(/^export\s+/,'')}
function run(code,ret,bindings={}){const out=ts.transpileModule(code+'\nreturn '+ret+';',{compilerOptions:{target:ts.ScriptTarget.ES2022},reportDiagnostics:true});assert.deepEqual(out.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),out.outputText)(...Object.values(bindings))}
const EMPTY_STATE=run('const '+variable(apiSource,'EMPTY_STATE').getText(apiSource),'EMPTY_STATE');
const refreshDecl=variable(app,'refresh'),refs=['refreshOrdinalRef','refreshAppliedOrdinalRef'].map(name=>variable(app,name));for(const r of refs){assert.equal(r.initializer.expression.getText(app),'useRef');assert.equal(r.initializer.arguments[0].getText(app),'0');}
assert.equal(refreshDecl.initializer.expression.getText(app),'useCallback');assert.equal(refreshDecl.initializer.arguments[1].getText(app),'[]');
const refreshCode=[...refs,refreshDecl].map(n=>'const '+n.getText(app)+';').join('\n');
const routeEffect=one(app,n=>ts.isCallExpression(n)&&n.expression.getText(app)==='useEffect'&&n.arguments[1]?.getText(app)==='[route,state.products]','actual route effect').arguments[0];
const retry=one(app,n=>ts.isJsxElement(n)&&n.openingElement.tagName.getText(app)==='button'&&n.children.some(c=>ts.isJsxText(c)&&c.getText(app).trim()==='Thử lại'),'actual retry');
const retryExpr=one(retry.openingElement,n=>ts.isJsxAttribute(n)&&n.name.getText(app)==='onClick','retry click').initializer.expression.getText(app);assert.equal(retryExpr,'() => void refresh()');
const navDecl=variable(app,'NAV'),navInit=navDecl.initializer;assert.ok(ts.isAsExpression(navInit)&&ts.isArrayLiteralExpression(navInit.expression));
const icons=Object.fromEntries(navInit.expression.elements.map(n=>{const icon=n.properties.find(p=>ts.isPropertyAssignment(p)&&p.name.getText(app)==='icon');assert.ok(icon&&ts.isIdentifier(icon.initializer));return [icon.initializer.getText(app),null]}));
const NAV=run('const '+navDecl.getText(app),'NAV',icons);
const clone=x=>structuredClone(x),plain=x=>JSON.parse(JSON.stringify(x)),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const product=(revision,status='draft')=>({id:'qa-product',title:'QA product '+revision,kind:'tshirt',revision,status,price:29,color:'#ffffff',mockupBackgroundColor:'#e8e6e2',artworkUrl:'/samples/qa-front.png',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,createdAt:'2027-01-02T00:00:00.000Z',sizes:['QA'],tags:['QA'],description:'Synthetic QA only'});
const snapshot=rev=>({products:[product(rev)],designs:[{id:'qa-design',title:'QA design '+rev,imageUrl:'/samples/qa-front.png'}],jobs:[{id:'qa-job',title:'QA task '+rev}],orders:[{id:'qa-order',reviewStatus:'reviewed'}],mockups:[{id:'qa-mockup',productId:'qa-product',status:'approved'}]});
const emptyView=()=>({state:clone(EMPTY_STATE),error:'',loading:true});
const full=x=>({...clone(EMPTY_STATE),...clone(x)});
const invalid=status=>'Phản hồi không hợp lệ ('+status+')';
const okFallback=status=>({error:invalid(status)});
const err=(name,message,code=null,sameReason=false)=>({kind:'reject',name,message,code,sameReason});
const fulfilled=value=>({kind:'fulfill',hasValue:value!==undefined,value:value??null});
const desc=x=>x==null?null:{name:typeof x.name==='string'?x.name:null,message:typeof x.message==='string'?x.message:null,code:typeof x.code==='number'?x.code:null};
const dfr=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
async function until(fn,name){for(let i=0;i<150;i++){if(fn())return;await Promise.resolve()}assert.fail(name+' bounded microtask wait')}
const encoder=new TextEncoder();

function transport(){
 const requests=[],controllers=new Map();
 function newSignal(label){const c=new AbortController();controllers.set(c.signal,label);return c}
 function fetch(url,options){
  assert.ok(typeof url==='string'&&url.startsWith('/api/'),'only local synthetic paths');
  const d=dfr(),r={index:requests.length,url,options,d,trace:[],response:null,body:null,closed:false,cause:undefined,hasCause:false,finished:false,info:null};
  requests.push(r);return d.promise
 }
 const api=run(decl(apiSource,'api'),'api',{fetch});
 const saveRecord=run('const '+variable(apiSource,'saveRecord').getText(apiSource),'saveRecord',{api});
 const deleteRecord=run('const '+variable(apiSource,'deleteRecord').getText(apiSource),'deleteRecord',{api});
 function start(label,mode,fn){const index=requests.length,ctrl=mode==='signal'?newSignal(label):null;
  const promise=fn(ctrl?.signal);assert.ok(promise instanceof Promise);assert.equal(requests.length,index+1);const r=requests[index];
  r.label=label;r.ctrl=ctrl;r.originalPromise=promise;assert.equal(r.options.signal,ctrl?.signal);
  const info={settled:false,result:null,error:undefined};
  r.info=info;info.promise=promise.then(value=>{info.result=fulfilled(value);info.settled=true},error=>{info.error=error;info.result=err(error?.name??null,error?.message??null,typeof error?.code==='number'?error.code:null,r.hasCause&&error===r.cause);info.settled=true});
  assert.equal(info.settled,false);return r;
 }
 function setCause(r,cause){r.cause=cause;r.hasCause=true}
 async function hold(r,status){
  assert.ok(!r.response&&!r.finished&&!r.info.settled);
  const stream=new ReadableStream({start(c){r.body=c}});
  r.response=new Response(stream,{status,headers:{'Content-Type':'application/json'}});
  assert.ok(r.response instanceof Response);assert.equal(r.response.bodyUsed,false);
  r.trace.push(['headers',status,r.response.ok],['enqueue-prefix','{']);r.body.enqueue(encoder.encode('{'));
  if(r.ctrl)r.ctrl.signal.addEventListener('abort',()=>{
   if(r.closed)return;const cause=r.ctrl.signal.reason;setCause(r,cause);r.closed=true;r.trace.push(['signal-abort-errors-stream',desc(cause)]);r.body.error(cause);
  },{once:true});
  r.d.resolve(r.response);
  await until(()=>r.response.bodyUsed,'actual Response.json starts reading stream');
  assert.equal(r.info.settled,false);r.trace.push(['json-consuming-held',r.response.bodyUsed,r.response.body.locked]);
  assert.equal(r.response.body.locked,true);
 }
 function immediate(r,status,source){assert.ok(!r.response);r.response=new Response(source,{status,...(source!==null?{headers:{'Content-Type':'application/json'}}:{})});r.trace.push(['headers',status,r.response.ok],['complete-body',source]);r.d.resolve(r.response)}
 async function finish(r,kind,value=null){
  assert.ok(!r.finished&&!r.info.settled);
  if(kind==='success'||kind==='http'){const status=kind==='http'?503:200,body=kind==='http'?{error:value}:value;
   if(r.body){assert.equal(r.response.status,status);const json=JSON.stringify(body);assert.ok(json.startsWith('{'));r.body.enqueue(encoder.encode(json.slice(1)));r.body.close();r.closed=true;r.trace.push(['close-valid-body',body]);}
   else immediate(r,status,JSON.stringify(body));
  }else if(kind==='json-status'){immediate(r,value[0],JSON.stringify(value[1]));}
  else if(kind==='malformed'){immediate(r,value,'{"unterminated":');}
  else if(kind==='empty'){immediate(r,204,null);}
  else if(kind==='body-abort'){assert.ok(r.body&&r.response.bodyUsed&&!r.closed);if(r.ctrl){assert.equal(r.ctrl.signal.aborted,false);r.ctrl.abort();assert.equal(r.ctrl.signal.aborted,true);assert.strictEqual(r.cause,r.ctrl.signal.reason);assert.equal(r.cause.name,'AbortError');}
   else {const cause=new DOMException('QA interrupted JSON body','AbortError');setCause(r,cause);r.closed=true;r.trace.push(['body-error',desc(cause)]);r.body.error(cause);}
  }else if(kind==='body-type'||kind==='body-null'){assert.ok(r.body&&r.response.bodyUsed&&!r.closed);const cause=kind==='body-type'?new TypeError('QA synthetic body failure'):null;setCause(r,cause);r.closed=true;r.trace.push(['body-error',desc(cause)]);r.body.error(cause);
  }else if(kind==='fetch-abort'||kind==='fetch-error'){assert.ok(!r.response);let cause;if(kind==='fetch-abort'){assert.ok(r.ctrl);r.ctrl.abort();cause=r.ctrl.signal.reason;}else cause=new Error(value);setCause(r,cause);r.trace.push(['fetch-reject',desc(cause)]);r.d.reject(cause);}
  else assert.fail(kind);
  r.finished=true;await r.info.promise;assert.equal(r.info.settled,true);
  if(r.response&&r.response.status!==204)assert.equal(r.response.bodyUsed,true);
  return clone(r.info.result);
 }
 function proof(r){assert.equal(r.finished,true);assert.ok(r.info.settled);return {label:r.label,request:{index:r.index,url:r.url,method:r.options.method,headers:r.options.headers??null,body:r.options.body??null,signal:r.options.signal?controllers.get(r.options.signal):null},status:r.response?.status??null,responseOK:r.response?.ok??null,bodyUsed:r.response?.bodyUsed??null,signalAborted:r.ctrl?.signal.aborted??null,cause:desc(r.cause),hasCause:r.hasCause,trace:clone(r.trace)}}
 return {api,saveRecord,deleteRecord,start,hold,finish,proof,requests};
}
const DCASE=[
 ['body-200-signal','get','signal',200,'body-abort',null,true],
 ['body-503-signal','get','signal',503,'body-abort',null,true],
 ['body-200-nosignal','get','manual',200,'body-abort',null,true],
 ['save-body-abort','save','manual',200,'body-abort',null,true],
 ['delete-body-abort','delete','manual',200,'body-abort',null,true],
 ['success-get','get','signal',null,'success',{qa:1},false],
 ['success-post','save','manual',null,'json-status',[201,{id:'qa-record',title:'QA saved'}],false],
 ['success-delete','delete','manual',null,'success',{ok:true},false],
 ['success-200-error-key','get','manual',null,'success',{error:'QA JSON payload',qa:2},false],
 ['malformed-200','get','manual',null,'malformed',200,false],
 ['malformed-503','get','manual',null,'malformed',503,false],
 ['empty-204','get','manual',null,'empty',null,false],
 ['http-explicit','get','manual',null,'http','QA service error',false],
 ['http-generic','get','manual',null,'json-status',[403,{qa:'forbidden'}],false],
 ['fetch-abort','get','signal',null,'fetch-abort',null,false],
 ['fetch-network','get','manual',null,'fetch-error','QA fetch failure',false],
 ['body-typeerror-200','get','signal',200,'body-type',null,false],
 ['body-typeerror-503','get','manual',503,'body-type',null,false],
 ['body-null-error','get','manual',200,'body-null',null,false],
];
const record={id:'qa-record',title:'QA record'},deleteId='qa/a?';
function directExpected(kind,value,status,cause,desired){
 if(kind==='body-abort'&&desired||kind==='fetch-abort'||kind==='fetch-error'){assert.ok(cause);return err(cause.name,cause.message,cause.code,true)}
 if(['body-abort','body-type','body-null','malformed','empty'].includes(kind)){return status>=200&&status<300?fulfilled(okFallback(status)):err('Error',invalid(status));}
 if(kind==='success')return fulfilled(value);
 if(kind==='http')return err('Error',value);
 if(kind==='json-status')return value[0]>=200&&value[0]<300?fulfilled(value[1]):err('Error',value[1].error||'Yêu cầu thất bại ('+value[0]+')');
 assert.fail(kind);
}
for(const [name,route,mode,heldStatus,kind,value,target] of DCASE)test('direct '+name,async()=>{
 const h=transport();const r=h.start('A',mode,signal=>route==='get'?h.api('/api/state',undefined,undefined,signal):route==='save'?h.saveRecord('products',record):h.deleteRecord('products',deleteId));
 if(heldStatus!==null)await h.hold(r,heldStatus);
 const actual=await h.finish(r,kind,value),wire=h.proof(r);const status=wire.status;
 const expectedWire=route==='get'?{index:0,url:'/api/state',method:'GET',headers:null,body:null,signal:mode==='signal'?'A':null}:route==='save'?{index:0,url:'/api/records/products',method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(record),signal:null}:{index:0,url:'/api/records/products/'+encodeURIComponent(deleteId),method:'DELETE',headers:null,body:null,signal:null};
 assert.deepEqual(wire.request,expectedWire);
 if(kind==='body-abort'){assert.equal(wire.cause.name,'AbortError');assert.equal(wire.cause.code,20);assert.ok(wire.trace.some(x=>same(x,['json-consuming-held',true,true])));}
 if(kind==='body-type'||kind==='body-null')assert.equal(wire.signalAborted,mode==='signal'?false:null);
 const old=directExpected(kind,value,status,wire.cause,false),desired=directExpected(kind,value,status,wire.cause,true);assert.equal(!same(old,desired),target);assert.ok(same(actual,old)||same(actual,desired),'exact old or desired direct result');
 console.log('BODY_PROOF '+JSON.stringify({name:'direct-'+name,scope:'direct',route,mode,heldStatus,kind,value,target,wire,actual,old,desired}));assert.ok(same(actual,desired),'body AbortError must be rethrown unchanged');
});

function routeRead(state){
 const calls=[];const effect=run('const effect='+routeEffect.getText(app),'effect',{route:'/products/qa-product',state,NAV,hasCatalogSnapshot,setPage:v=>calls.push(['page',v]),setEditing:v=>calls.push(['editing',clone(v)])});effect();return calls
}
function expectedRoute(state){return [['page','products'],['editing',clone(state.products.find(p=>p.id==='qa-product')??null)]]}
function appHarness(){
 const h=transport(),refVals=[];let view=emptyView();const setters=[],completed=[];
 const write=(k,v)=>{view={...view,[k]:clone(v)};setters.push([k,clone(v)])};
 const refresh=run(refreshCode,'refresh',{api:h.api,EMPTY_STATE,setState:v=>write('state',v),setError:v=>write('error',v),setLoading:v=>write('loading',v),useRef:x=>{const r={current:x};refVals.push(r);return r},useCallback:(f,d)=>{assert.deepEqual(d,[]);return f}});
 assert.equal(refVals.length,2);
 function launch(label,mode){return h.start(label,mode==='signal'?'signal':'manual',signal=>refresh(signal))}
 function start(label,mode){if(mode==='retry'){let r=null;const handler=run('const retry='+retryExpr,'retry',{refresh:()=>{r=launch(label,'manual');return r.originalPromise;}});assert.equal(handler(),undefined);assert.ok(r);return r}return launch(label,mode)}
 async function finish(r,kind,value){const result=await h.finish(r,kind,kind==='success'?snapshot(value):value);assert.deepEqual(result,fulfilled(undefined),'refresh Promise<void> remains fulfilled');completed.push(r.label);}
 const observation=(op,start)=>({op:clone(op),delta:clone(setters.slice(start)),view:clone(view),issued:refVals[0].current,applied:refVals[1].current,completed:[...completed],route:routeRead(view.state)});
 return {h,start,finish,observation,setters,completed};
}
const S=(l,m='manual')=>['start',l,m],H=(l,s=200)=>['hold',l,s],F=(l,k,v=null)=>['finish',l,k,v];
const ACASE=[
 ['initial-body-200',[S('A','signal'),H('A'),F('A','body-abort')],true],
 ['populated-body-200',[S('A'),F('A','success',1),S('B','signal'),H('B'),F('B','body-abort')],true],
 ['populated-body-503',[S('A'),F('A','success',1),S('B','signal'),H('B',503),F('B','body-abort')],true],
 ['new-body-abort-older-success',[S('A'),S('B','signal'),H('B'),F('B','body-abort'),F('A','success',1)],true],
 ['new-body-abort-older-failure',[S('A'),S('B','signal'),H('B',503),F('B','body-abort'),F('A','fetch-error','QA earlier network error')],true],
 ['old-body-abort-newer-pending',[S('A'),F('A','success',1),S('B','signal'),H('B'),S('C'),F('B','body-abort'),F('C','success',2)],true],
 ['retry-body-abort-keeps-error',[S('A'),F('A','http','QA existing error'),S('B','retry'),H('B'),F('B','body-abort'),S('C','retry'),F('C','success',2)],true],
 ['three-overlap-two-body-aborts',[S('A'),S('B','signal'),H('B'),S('C','signal'),H('C',503),F('C','body-abort'),F('B','body-abort'),F('A','success',1)],true],
 ['stale-body-abort-after-success',[S('A','signal'),H('A'),S('B'),F('B','success',2),F('A','body-abort')],false],
 ['stale-body-abort-after-error',[S('A','signal'),H('A',503),S('B'),F('B','http','QA newer HTTP error'),F('A','body-abort')],false],
 ['ordinary-held-stale-success',[S('A','signal'),H('A'),S('B'),F('B','success',2),F('A','success',1)],false],
 ['malformed-200-existing-fallback',[S('A'),F('A','success',1),S('B'),F('B','malformed',200)],false],
 ['malformed-503-existing-fallback',[S('A'),F('A','success',1),S('B'),F('B','malformed',503)],false],
 ['ordinary-error-retry',[S('A'),F('A','http','QA HTTP earlier'),S('B','retry'),F('B','success',2)],false],
 ['ordinary-fetch-abort-pending',[S('A','signal'),S('B'),F('A','fetch-abort'),F('B','success',2)],false],
 ['nonabort-body-error-existing-fallback',[S('A'),F('A','success',1),S('B','signal'),H('B'),F('B','body-type')],false],
];
function model(plan,desired){
 const ord=new Map(),statuses=new Map(),completed=[],view=emptyView(),steps=[];let issued=0,applied=0;
 for(const op of plan){const [action,l,kind,value]=op;let delta=[];
  if(action==='start')ord.set(l,++issued);
  else if(action==='hold')statuses.set(l,kind);
  else {assert.equal(action,'finish');completed.push(l);const id=ord.get(l);if(id>=applied){
   const abort=kind==='fetch-abort'||kind==='body-abort'&&desired;
   if(abort)delta=[['loading',false]];
   else {applied=id;
    let success=null,failure=null;
    if(kind==='success')success=snapshot(value);
    else if(kind==='http'||kind==='fetch-error')failure=value;
    else if(kind==='malformed'||kind==='body-abort'||kind==='body-type'){const status=kind==='malformed'?value:statuses.get(l);if(status>=200&&status<300)success=okFallback(status);else failure=invalid(status);}
    else assert.fail(kind);
    delta=success!==null?[['state',full(success)],['error',''],['loading',false]]:[['error',failure],['loading',false]];
   }
   for(const [k,v] of delta)view[k]=clone(v);
  }}
  steps.push({op:clone(op),delta:clone(delta),view:clone(view),issued,applied,completed:[...completed],route:expectedRoute(view.state)});
 }
 return steps;
}
for(const [name,plan,target] of ACASE)test('refresh '+name,async()=>{
 const a=appHarness(),req=new Map(),steps=[];
 for(const op of plan){const [action,l,k,v]=op,start=a.setters.length;
  if(action==='start'){assert.ok(!req.has(l));req.set(l,a.start(l,k));}
  else if(action==='hold')await a.h.hold(req.get(l),k);
  else await a.finish(req.get(l),k,v);
  steps.push(a.observation(op,start));
 }
 const wire=[...req.values()].map(r=>a.h.proof(r));const planStarts=plan.filter(x=>x[0]==='start');
 assert.deepEqual(wire.map(w=>w.request),planStarts.map((x,i)=>({index:i,url:'/api/state',method:'GET',headers:null,body:null,signal:x[2]==='signal'?x[1]:null})));
 for(const w of wire)if(w.trace.some(x=>['signal-abort-errors-stream','body-error'].includes(x[0])&&x[1]?.name==='AbortError'))assert.ok(w.trace.some(x=>same(x,['json-consuming-held',true,true])));
 const old=model(plan,false),desired=model(plan,true);assert.equal(!same(old,desired),target);assert.ok(same(steps,old)||same(steps,desired),'exact old or desired app trajectory');
 console.log('BODY_PROOF '+JSON.stringify({name:'refresh-'+name,scope:'refresh',target,plan,wire,steps,old,desired}));assert.ok(same(steps,desired),'body AbortError must not apply state/error or advance refresh watermark');
});

test('actual App route, refresh/retry and API contract remain linked',()=>{
 assert.ok(refreshDecl.getText(app).includes("api<AppState>('/api/state', undefined, undefined, signal)"));
 assert.ok(routeEffect.getText(app).includes('state.products.find')&&routeEffect.getText(app).includes('setEditing'));
 assert.equal(retryExpr,'() => void refresh()');
 assert.ok(decl(apiSource,'api').includes('response.json()')&&decl(apiSource,'api').includes('await fetch('));
 assert.equal(NAV.filter(x=>x.id==='products').length,1);
});
