import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,createCatalogProduct,validateProductType,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarPageOrder} from '../shared/calendar.mjs';
import {fitLayer as fitCanvasLayer,fitLayerToSurfaces,layersFromLayout,layoutWithLayers,resolvePrintSurface,layersForColor} from '../shared/print-layout.mjs';
const src=(path,kind)=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,kind);
const fields=src('../src/components/fields.tsx',ts.ScriptKind.TSX),editor=src('../src/editor/ProductEditor.tsx',ts.ScriptKind.TSX),types=src('../src/pages/ProductTypes.tsx',ts.ScriptKind.TSX);
function find(root,pred){const a=[];function walk(n){if(pred(n))a.push(n);ts.forEachChild(n,walk)}walk(root);return a}
function one(root,pred,label){const a=find(root,pred);assert.equal(a.length,1,label);return a[0]}
function declaration(root,name){return one(root,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name)}
function decl(root,name){return declaration(root,name).getText().replace(/^export\s+/,'')}
function evalCode(code,result,bindings={}){const out=ts.transpileModule(code+'\nreturn '+result+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},reportDiagnostics:true});assert.deepEqual(out.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),out.outputText)(...Object.values(bindings))}
function expr(root,n,bindings={}){return evalCode('const out='+n.getText(root)+';','out',bindings)}
function variable(root,name){return one(root,n=>ts.isVariableDeclaration(n)&&n.name.getText()===name,name)}
function callback(root,name,bindings={}){const v=variable(root,name).initializer;assert.ok(ts.isCallExpression(v)&&['useCallback','useMemo'].includes(v.expression.getText(root)));return expr(root,v.arguments[0],bindings)}
const ed=declaration(editor,'ProductEditor');
const edInit=name=>{const a=ed.body.statements.filter(ts.isVariableStatement).flatMap(x=>[...x.declarationList.declarations]).filter(x=>x.name.getText(editor)===name);assert.equal(a.length,1,name);return a[0].initializer};
function edCb(name,bindings={}){const i=edInit(name);assert.ok(ts.isCallExpression(i)&&['useCallback','useMemo'].includes(i.expression.getText(editor)));return expr(editor,i.arguments[0],bindings)}
function jsx(root,tag,attrName,contains){return one(root,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText()==tag&&(!attrName||n.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText()===attrName&&a.initializer?.getText().includes(contains))),tag+' '+contains)}
function attr(root,node,k,b={}){let a=node.attributes.properties.find(x=>ts.isJsxAttribute(x)&&x.name.getText(root)===k);if(!a)return undefined;assert.ok(a.initializer);if(ts.isStringLiteral(a.initializer))return a.initializer.text;assert.ok(ts.isJsxExpression(a.initializer)&&a.initializer.expression);return expr(root,a.initializer.expression,b)}
const textNode=jsx(declaration(editor,'TextProperties'),'ColorField','label','Màu chữ'),panel=declaration(editor,'PropertiesPanel');
const productNode=jsx(panel,'ColorField','label','Màu sản phẩm'),backgroundNode=jsx(panel,'ColorField','label','Màu nền mockup');
const panelMount=jsx(ed,'PropertiesPanel'),infoNode=jsx(declaration(types,'InfoTab'),'ColorField','label','Nền preview'),options=declaration(types,'OptionsTab'),paletteNode=jsx(options,'ColorField','className','pt-color-picker');
const normalizeHex=evalCode(decl(editor,'normalizeHex'),'normalizeHex'),getSurfaceLayout=evalCode(decl(editor,'getSurfaceLayout'),'getSurfaceLayout'),surfaceExportSize=evalCode(decl(editor,'surfaceExportSize'),'surfaceExportSize');
const syncCatalogProduct=evalCode(decl(editor,'syncCatalogProduct'),'syncCatalogProduct',{getSurfaceLayout,surfaceExportSize,resolvePrintSurface});
const assertCalendarRasterBudget=evalCode(decl(editor,'assertCalendarRasterBudget'),'assertCalendarRasterBudget',{calendarPageOrder,resolvePrintSurface,surfaceExportSize});
const buildCombinations=evalCode(decl(types,'buildCombinations'),'buildCombinations');
const clone=x=>structuredClone(x),plain=x=>JSON.parse(JSON.stringify(x)),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stamp='2027-01-02T00:00:00.000Z',asset='/samples/qa.png';
const target={id:'qa-text',name:'QA contrast',type:'text',visible:true,locked:false,x:.25,y:.25,width:.2,height:.2,rotation:0,text:'Chữ thử',font:'Lora',weight:700,sizePt:18,color:'#292d27',autoContrast:true,align:'center',tracking:0};
const art={id:'qa-image',name:'QA art',type:'image',visible:true,locked:false,x:.55,y:.55,width:.2,height:.2,rotation:0,src:asset,designId:'qa-design'};
function fixture(name,kind){
 if(kind==='direct')return null;
 const t=createProductType('tshirt','type-'+name,'QA');t.createdAt=stamp;t.updatedAt=stamp;t.revision=7;
 t.colors=t.colors.slice(0,2).map((c,i)=>({...c,hex:i?'#ffffff':'#292d27'}));t.sizes=t.sizes.slice(0,2);
 t.combinations=t.sizes.flatMap((s,i)=>t.colors.map((c,j)=>({colorId:c.id,sizeId:s.id,enabled:true,...(i===0&&j===0?{cost:3,price:24}:{}),...(i===1&&j===1?{enabled:false}:{})})));
 t.defaultBackground='#e8e6e2';t.surfaces=t.surfaces.map(s=>({...s,widthMm:200,heightMm:200,safeInsetMm:10,handleGapMm:0}));
 assert.strictEqual(validateProductType(t),t);
 if(kind.startsWith('type-'))return t;
 let p=createCatalogProduct(t,{id:'qa-design',title:'QA',imageUrl:asset,createdAt:stamp},{id:'product-'+name});p.createdAt=stamp;p.revision=7;
 if(kind!=='text'){const {catalog,...old}=p;return {...old,color:'#123456',mockupBackgroundColor:'#e8e6e2'};}
 p.catalog.layouts=p.catalog.layouts.map(l=>l.surfaceId==='front'?layoutWithLayers(l,[art,target]):l);
 p=syncCatalogProduct(p,p.catalog);assert.strictEqual(validateCatalogProduct(p),p);
 return p;
}
function textContext(draft){
 const catalog=draft.catalog,currentSide='front',surface=resolvePrintSurface(catalog,'front',catalog.selectedSurfaceId),layout=getSurfaceLayout(catalog,surface.id,draft),layers=layersFromLayout(layout);
 const shown=layersForColor({...layout,layers},catalog.selectedColorId,catalog.typeSnapshot.colors.find(c=>c.id===catalog.selectedColorId).hex);
 const layer=shown.find(x=>x.id===target.id),selected=layers.find(x=>x.id===target.id);
 const other=catalog.typeSnapshot.colors.find(x=>x.id!==catalog.selectedColorId);
 const alt=layersForColor({...layout,layers},other.id,other.hex).find(x=>x.id===target.id).color;
 const layerFitSurfaces=edCb('layerFitSurfaces',{catalog,surface})();const imageFitSurfaces=edCb('imageFitSurfaces',{catalog,surface})();const printAspect=surface.widthMm/surface.heightMm;
 const fitLayer=edCb('fitLayer',{fitCanvasLayer,fitLayerToSurfaces,layerFitSurfaces,imageFitSurfaces});
 return {catalog,surface,layout,layers,shown,layer,selected,alt,currentSide,layerFitSurfaces,imageFitSurfaces,printAspect,fitLayer};
}
const initialState=(initial,kind)=>({current:clone(initial),past:kind==='direct'||kind.startsWith('type-')?[]:Array.from({length:40},(_,i)=>({...clone(initial),title:'QA prior '+i})),future:kind==='direct'||kind.startsWith('type-')?[]:[{...clone(initial),title:'QA future 1'},{...clone(initial),title:'QA future 2'}],generation:7,dirty:false,message:'existing message',writes:[]});
function summarize(s,kind){
 let contrast=null;if(kind==='text'){const c=textContext(s.current);contrast={storedColor:c.selected.color,autoContrast:c.selected.autoContrast,shownColor:c.layer.color,otherColor:c.alt};}
 return {draftHash:hash(s.current),pastHash:hash(s.past),futureHash:hash(s.future),pastCount:s.past.length,futureCount:s.future.length,generation:s.generation,dirty:s.dirty,message:s.message,writes:[...s.writes],contrast};
}
function propsForModel(s,kind,external){
 if(kind==='direct')return {value:external.value,owner:external.owner,ariaLabel:'QA color',label:undefined,className:undefined};
 if(kind==='text')return {value:textContext(s.current).layer.color,owner:kind,label:'Màu chữ',ariaLabel:'Màu chữ',className:undefined};
 if(kind==='legacy-color')return {value:s.current.color,owner:kind,label:'Màu sản phẩm',ariaLabel:'Màu sản phẩm',className:undefined};
 if(kind==='legacy-background')return {value:s.current.mockupBackgroundColor,owner:kind,label:'Màu nền mockup',ariaLabel:'Màu nền mockup',className:undefined};
 if(kind==='type-background')return {value:s.current.defaultBackground,owner:kind,label:'Nền preview',ariaLabel:'Nền preview',className:undefined};
 return {value:s.current.colors[0].hex,owner:kind,label:undefined,ariaLabel:'Màu '+s.current.colors[0].name,className:'pt-color-picker'};
}
function expectedModelCommit(s,kind,value){
 if(kind==='direct')return;
 const before=s.current;let next;
 if(kind==='text'){
  const c=textContext(before),rows=c.layers.map(l=>l.id===target.id?c.fitLayer({...l,color:value,autoContrast:false},c.printAspect):l);
  const updated=layoutWithLayers(c.layout,rows),layout={...updated,placement:fitLayerToSurfaces(updated.placement,c.imageFitSurfaces)};
  next=syncCatalogProduct(before,{...c.catalog,layouts:c.catalog.layouts.map(l=>l.surfaceId===c.surface.id?layout:l)});
  assert.strictEqual(validateCatalogProduct(next),next);
 }else if(kind==='legacy-color')next={...before,color:value};
 else if(kind==='legacy-background')next={...before,mockupBackgroundColor:value};
 else if(kind==='type-background')next={...before,defaultBackground:value};
 else {assert.equal(kind,'type-palette');next={...before,colors:before.colors.map((c,i)=>i===0?{...c,hex:value}:c),combinations:[...before.combinations]};}
 s.generation++;
 if(kind.startsWith('type-')){assert.strictEqual(validateProductType(next),next);s.current=next;s.dirty=true;s.writes.push('draft','dirty');}
 else{s.past=[...s.past.slice(-39),before];s.future=[];s.current=next;s.dirty=true;s.message='';s.writes.push('past','future','draft','dirty','message');}
}
function actualConsumer(initial,kind,external){
 const s=initialState(initial,kind),notices=[],editRef={current:s.generation},typeRef={current:s.generation};
 function set(name,value){s.writes.push(name);s[name]=typeof value==='function'?value(s[name]):value;}
 const setters={setPast:x=>set('past',x),setFuture:x=>set('future',x),setDraft:x=>set('current',x),setDirty:x=>set('dirty',x),setMessage:x=>set('message',x)};
 // Keep the captured call name, rather than the fixture's internal 'current' property name.
 setters.setDraft=x=>{s.writes.push('draft');s.current=typeof x==='function'?x(s.current):x};
 function readProps(){
  if(kind==='direct')return {value:external.value,owner:external.owner,ariaLabel:'QA color',onChange:()=>{}};
  const draft=s.current;let root,node,b;
  if(kind.startsWith('type-')){
   const update=callback(types,'update',{generationRef:typeRef,setDraft:setters.setDraft,setDirty:setters.setDirty});
   if(kind==='type-background'){root=types;node=infoNode;b={draft,update};}
   else {const code=decl(options,'setColors')+'\nconst '+variable(options,'patchColor').getText(types)+';';
    const patchColor=evalCode(code,'patchColor',{draft,update,buildCombinations});root=types;node=paletteNode;b={color:draft.colors[0],index:0,patchColor};}
  }else{
   const pushHistory=edCb('pushHistory',{draft,setPast:setters.setPast,setFuture:setters.setFuture});
   const applyDraft=edCb('applyDraft',{pushHistory,localEditGenerationRef:editRef,setDraft:setters.setDraft,setDirty:setters.setDirty,setMessage:setters.setMessage});
   const onDraft=attr(editor,panelMount,'onDraft',{applyDraft});
   if(kind==='text'){
    const c=textContext(draft),{catalog,surface,layout,layers,selected,layer,currentSide,imageFitSurfaces,printAspect,fitLayer}=c;
    const updateCatalog=edCb('updateCatalog',{draft,syncCatalogProduct,assertCalendarRasterBudget,applyDraft,onNotify:(...x)=>notices.push(x)});
    const updateLayout=edCb('updateLayout',{catalog,surface,draft,getSurfaceLayout,updateCatalog});
    const writeLayers=edCb('writeLayers',{catalog,surface,updateLayout,draft,currentSide,applyDraft,imageFitSurfaces,layoutWithLayers,fitLayerToSurfaces});
    const patchLayer=edCb('patchLayer',{layers,printAspect,fitLayer,writeLayers});const onPatch=attr(editor,panelMount,'onPatch',{selected,patchLayer});
    root=editor;node=textNode;b={layer,onPatch,normalizeHex};
   }else{root=editor;node=kind==='legacy-color'?productNode:backgroundNode;b={draft,onDraft,normalizeHex};}
  }
  const props={owner:kind};for(const k of ['label','ariaLabel','className','value','onChange']){const v=attr(root,node,k,b);if(v!==undefined)props[k]=v}
  assert.equal(typeof props.onChange,'function');return props;
 }
 function syncGen(){s.generation=kind.startsWith('type-')?typeRef.current:editRef.current;assert.deepEqual(notices,[]);}
 return {s,readProps,syncGen};
}
const virtualReact={createElement:(type,props,...children)=>({type,props:{...(props??{}),children}})};
function actualRun(initial,kind,plan){
 let now=0,seq=0,live,hasLive=false,unmounted=false,tree,phase='setup';
 const timerRef={current:0},timers=new Map(),effects=[],queue=[],timerTrace=[],callbacks=[],transitions=[],records=new Map(),steps=[];
 const external={value:'#112233',owner:'A'},consumer=actualConsumer(initial,kind,external);let effectIndex=0;
 const window={
  setTimeout(fn,ms){const id=++seq;assert.equal(ms,120);timers.set(id,{fn,due:now+ms});timerTrace.push(['set',id,ms,now]);return id},
  clearTimeout(id){timerTrace.push(['clear',id,timers.has(id),now]);timers.delete(id)}
 };
 const field=evalCode(decl(fields,'ColorField'),'ColorField',{React:virtualReact,window,
  useState(v){if(!hasLive){live=typeof v==='function'?v():v;hasLive=true;}return [live,v=>{live=typeof v==='function'?v(live):v}]},
  useRef(v){assert.equal(v,0);return timerRef},
  useEffect(fn,deps){const i=effectIndex++;if(!effects[i]||!equal(effects[i].deps,deps)){const prior=effects[i];queue.push(()=>{if(prior?.cleanup)prior.cleanup();effects[i]={deps:clone(deps),cleanup:fn()}})}},
  startTransition(fn){transitions.push(now);fn()}
 });
 function get(root,pred){let a=[];function walk(n){if(!n||typeof n!=='object')return;if(pred(n))a.push(n);for(const child of [n.props?.children].flat(Infinity))walk(child)}walk(root);assert.equal(a.length,1);return a[0]}
 function build(){const p=consumer.readProps(),oldHandler=p.onChange;const wrapped={...p,onChange:value=>{callbacks.push({owner:p.owner,value,token:timerRef.current,at:now,phase});oldHandler(value);consumer.syncGen();}};effectIndex=0;return field(wrapped);}
 function render(){if(unmounted)return;tree=build();while(queue.length)queue.shift()();if(get(tree,n=>n.type==='input').props.value!==live){tree=build();assert.equal(queue.length,0)}}
 function input(){assert.equal(unmounted,false);return get(tree,n=>n.type==='input')}
 function capture(op){const s=consumer.s;consumer.syncGen();records.set(hash(s.current),plain(s.current));let view=null;
  if(!unmounted){const i=input(),box=get(tree,n=>n.type==='span'&&typeof n.props.className==='string'&&n.props.className.startsWith('color-field')),b=get(tree,n=>n.type==='b');assert.equal(i.props.type,'color');assert.equal(i.props.value,live);assert.equal(box.props.style['--live-color'],live);assert.deepEqual(b.props.children,[live.toUpperCase()]);view={value:i.props.value,ariaLabel:i.props['aria-label'],display:b.props.children[0],css:box.props.style['--live-color']};}
  steps.push({op:clone(op),now,view,token:timerRef.current,pending:[...timers].map(([id,t])=>[id,t.due]),callbacks:clone(callbacks),timerTrace:clone(timerTrace),transitions:[...transitions],model:summarize(s,kind),unmounted});}
 render();capture(['initial']);
 for(const op of plan){const [action,v,w]=op;
  if(action==='focus'){assert.equal(typeof input().props.onFocus,'undefined');}
  else if(action==='change'||action==='blur'){phase=action;const handler=input().props[action==='change'?'onChange':'onBlur'];assert.equal(typeof handler,'function');handler({target:{value:v}});render();}
  else if(action==='advance'){const end=now+v;while(true){const next=[...timers.entries()].filter(([,t])=>t.due<=end).sort((a,b)=>a[1].due-b[1].due||a[0]-b[0])[0];if(!next)break;const [id,t]=next;now=t.due;timers.delete(id);timerTrace.push(['fire',id,now]);phase='timer';t.fn();render();}now=end;}
  else if(action==='prop'){assert.equal(kind,'direct');external.value=v;external.owner=w;render();}
  else if(action==='unmount'){assert.equal(unmounted,false);for(const e of effects)if(e.cleanup)e.cleanup();unmounted=true;tree=null;}
  else assert.fail(action);
  capture(op);
 }
 assert.deepEqual(initial,fixtureSnapshot.get(hash(initial)),'input fixture immutable');return {steps,records:[...records]};
}
const fixtureSnapshot=new Map();
function oracle(initial,kind,plan,fixed){
 const s=initialState(initial,kind),external={value:'#112233',owner:'A'},records=new Map(),steps=[],callbacks=[],timerTrace=[],transitions=[];
 let now=0,seq=0,token=0,live,observedValue,pending=null,unmounted=false;
 function render(){if(unmounted)return;const p=propsForModel(s,kind,external);if(observedValue!==p.value){observedValue=p.value;live=p.value}}
 function clear(){timerTrace.push(['clear',token,!!pending&&pending.id===token,now]);if(pending?.id===token)pending=null;}
 function commit(owner,value,phase){callbacks.push({owner,value,token,at:now,phase});expectedModelCommit(s,kind,value);render()}
 function capture(op){records.set(hash(s.current),plain(s.current));const p=propsForModel(s,kind,external),view=unmounted?null:{value:live,ariaLabel:p.ariaLabel,display:live.toUpperCase(),css:live};
  steps.push({op:clone(op),now,view,token,pending:pending?[[pending.id,pending.due]]:[],callbacks:clone(callbacks),timerTrace:clone(timerTrace),transitions:[...transitions],model:summarize(s,kind),unmounted});}
 render();capture(['initial']);
 for(const op of plan){const [a,v,w]=op;
  if(a==='focus'){}
  else if(a==='change'){live=v;clear();token=++seq;pending={id:token,due:now+120,owner:propsForModel(s,kind,external).owner,value:v};timerTrace.push(['set',token,120,now]);render();}
  else if(a==='blur'){if(!fixed||token){clear();if(fixed)token=0;commit(propsForModel(s,kind,external).owner,v,'blur');}}
  else if(a==='advance'){const end=now+v;if(pending&&pending.due<=end){const t=pending;now=t.due;pending=null;timerTrace.push(['fire',t.id,now]);if(fixed)token=0;transitions.push(now);commit(t.owner,t.value,'timer');}now=end;}
  else if(a==='prop'){external.value=v;external.owner=w;render();}
  else if(a==='unmount'){clear();unmounted=true;}
  else assert.fail(a);
  capture(op);
 }return {steps,records:[...records]};
}
const foc=['focus'],change=v=>['change',v],blur=v=>['blur',v],advance=v=>['advance',v],prop=(v,owner)=>['prop',v,owner],unmount=['unmount'];
const RED='#cc2233',GREEN='#336644',BLUE='#113388';
const consumers=['text','legacy-color','legacy-background','type-background','type-palette'];
const initialValue={text:'#ffffff','legacy-color':'#123456','legacy-background':'#e8e6e2','type-background':'#e8e6e2','type-palette':'#292d27'};
const cases=[];
for(const kind of consumers){
 cases.push([kind+'-untouched-blur',kind,[foc,blur(initialValue[kind])],true]);
 cases.push([kind+'-timed-then-blur',kind,[change(RED),advance(119),advance(1),blur(RED),advance(121)],true]);
 cases.push([kind+'-pending-blur',kind,[change(GREEN),advance(30),blur(GREEN),advance(200)],false]);
}
cases.push(
 ['text-rapid-pending-blur','text',[change(RED),advance(50),change(GREEN),advance(69),blur(GREEN),advance(200)],false],
 ['text-rapid-timer-then-blur','text',[change(RED),advance(50),change(GREEN),advance(119),advance(1),blur(GREEN)],true],
 ['text-independent-bursts','text',[change(RED),advance(120),change(GREEN),advance(10),blur(GREEN),advance(200)],false],
 ['text-explicit-same-rgb','text',[change('#ffffff'),blur('#ffffff'),advance(300)],false],
 ['text-repeated-idle-blur','text',[foc,blur('#ffffff'),foc,blur('#ffffff')],true],
 ['direct-latest-timed','direct',[change(RED),advance(50),change(GREEN),advance(119),advance(1)],false],
 ['direct-pending-prop-old-callback','direct',[change(RED),advance(20),prop(BLUE,'B'),advance(100)],false],
 ['direct-pending-prop-current-blur','direct',[change(RED),advance(20),prop(BLUE,'B'),blur(BLUE),advance(200)],false],
 ['direct-idle-prop-then-blur','direct',[prop(BLUE,'B'),foc,blur(BLUE)],true],
 ['direct-unmount-pending','direct',[change(RED),advance(50),unmount,advance(200)],false],
 ['direct-unmount-fired','direct',[change(RED),advance(120),unmount,advance(200)],false],
 ['direct-prop-sync-only','direct',[prop(BLUE,'B'),prop(GREEN,'C')],false],
);
for(const [name,kind,plan,targetRed] of cases)test('color '+name,()=>{
 const initial=fixture(name,kind);fixtureSnapshot.set(hash(initial),clone(initial));
 if(kind==='text'){const ctx=textContext(initial);assert.equal(ctx.layer.color,'#ffffff');assert.equal(ctx.selected.color,'#292d27');assert.equal(ctx.selected.autoContrast,true);assert.equal(ctx.alt,'#292d27');}
 const actual=actualRun(initial,kind,plan),old=oracle(initial,kind,plan,false),desired=oracle(initial,kind,plan,true);
 // Controls may intentionally have different internal token/clear traces, but not different callbacks/models.
 const observable=x=>x.steps.map(s=>({op:s.op,view:s.view,pending:s.pending,callbacks:s.callbacks.map(({token,...c})=>c),transitions:s.transitions,model:s.model,unmounted:s.unmounted}));
 assert.equal(!equal(observable(old),observable(desired)),targetRed);
 assert.ok(equal(actual,old)||equal(actual,desired),'exact old or desired full callback/timer/model trajectory');
 const final=actual.steps.at(-1);
 console.log('COLOR_PROOF '+JSON.stringify({name,kind,plan,targetRed,initial,actual,old,desired}));
 assert.ok(equal(observable(actual),observable(desired)),'no unintended or duplicate color commit');
 // Preserve full desired token and callback semantics for candidate while old positive controls allow only known private timer differences.
 const candidateHasGuard=decl(fields,'ColorField').includes('if (!timer.current) return;');
 if(candidateHasGuard)assert.deepEqual(actual,desired);
});
test('all five actual ColorField consumer bindings and distinct NumberField/RangeField routes',()=>{
 assert.equal(attr(editor,textNode,'label'),'Màu chữ');assert.equal(attr(editor,productNode,'label'),'Màu sản phẩm');assert.equal(attr(editor,backgroundNode,'label'),'Màu nền mockup');
 assert.equal(attr(types,infoNode,'label'),'Nền preview');assert.equal(attr(types,paletteNode,'className'),'pt-color-picker');
 assert.ok(decl(fields,'NumberField').includes('function commit')&&decl(fields,'RangeField').includes('onPointerUp'));
});
