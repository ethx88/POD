import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCatalogProduct,createProductType,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarPageOrder} from '../shared/calendar.mjs';
import {fitLayer as fitCanvasLayer,fitResizedLayer as fitCanvasResizedLayer,fitLayerToSurfaces,layersFromLayout,layoutWithLayers,resolvePrintSurface,layersForColor,resizeLayer} from '../shared/print-layout.mjs';
import {constrainPlacement} from '../src/editor/geometry.mjs';

const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function one(pred,label,root=source){const ns=[];function visit(n){if(pred(n))ns.push(n);ts.forEachChild(n,visit)}visit(root);assert.equal(ns.length,1,label);return ns[0]}
function run(text,result,bindings={}){const compiled=ts.transpileModule(text+'\nreturn '+result+';',{compilerOptions:{target:ts.ScriptTarget.ES2022},reportDiagnostics:true});assert.deepEqual(compiled.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),compiled.outputText)(...Object.values(bindings))}
function decl(name,bindings={}){return run(one(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(source),name,bindings)}
const editor=one(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ProductEditor','ProductEditor');
function init(name){const found=editor.body.statements.filter(ts.isVariableStatement).flatMap(n=>[...n.declarationList.declarations]).filter(n=>n.name.getText(source)===name);assert.equal(found.length,1,name+' top-level editor binding');return found[0].initializer}
function expr(n,bindings={}){return run('const result = '+n.getText(source)+';','result',bindings)}
function callback(name,b={}){const n=init(name);assert.ok(ts.isCallExpression(n));assert.ok(['useCallback','useMemo'].includes(n.expression.getText(source)));return expr(n.arguments[0],b)}
function value(name,b={}){return expr(init(name),b)}
function opening(root,part){return one(n=>(ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n))&&n.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText(source)==='className'&&a.initializer?.getText(source).includes(part)),part,root)}
function attribute(n,k){const a=n.attributes.properties.find(x=>ts.isJsxAttribute(x)&&x.name.getText(source)===k);assert.ok(a?.initializer&&ts.isJsxExpression(a.initializer)&&a.initializer.expression,k);return a.initializer.expression}
const stage=opening(source,'pod-print-stage'),boxFun=one(n=>ts.isFunctionExpression(n)&&n.name?.text==='LayerBox','LayerBox');
const box=opening(boxFun,'pod-layer-box'),grip=opening(boxFun,'pod-layer-handle'),rotator=opening(boxFun,'pod-layer-rotate');
const layerComponent=one(n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(source)==='LayerBox','actual LayerBox use');
const faceComponent=one(n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(source)==='Segmented'&&n.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText(source)==='ariaLabel'&&a.initializer?.getText(source)==='"Góc xem sản phẩm"'),'view selector');
const rotationField=one(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='RotationField','separate slider');
const startEffect=one(n=>ts.isCallExpression(n)&&n.expression.getText(source)==='useEffect'&&n.arguments[1]?.getText(source)==='[product.id]','product adoption').arguments[0];
const revisionEffect=one(n=>ts.isCallExpression(n)&&n.expression.getText(source)==='useEffect'&&n.arguments[1]?.getText(source)==='[product, draft.id, dirty]','revision adoption').arguments[0];
const deleteToastOwner=decl('deleteToastOwner'),legacyLayers=decl('legacyLayers'),getSurfaceLayout=decl('getSurfaceLayout'),surfaceExportSize=decl('surfaceExportSize'),snapLayer=decl('snapLayer');
const syncCatalogProduct=decl('syncCatalogProduct',{getSurfaceLayout,surfaceExportSize,resolvePrintSurface});
const assertCalendarRasterBudget=decl('assertCalendarRasterBudget',{calendarPageOrder,resolvePrintSurface,surfaceExportSize});
const normalizeHex=decl('normalizeHex'),sanitizeProduct=decl('sanitizeProduct',{constrainPlacement,normalizeHex});
const plain=x=>JSON.parse(JSON.stringify(x)),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const geoKeys=['x','y','width','height','rotation'],geo=l=>Object.fromEntries(geoKeys.map(k=>[k,l[k]]));
const styleKeys=['left','top','width','height','transform'];
const geomStyle=s=>Object.fromEntries(styleKeys.map(k=>[k,s[k]]));
const boxStyle=(layer,index=0)=>expr(attribute(box,'style'),{layer,index});
const stamp='2027-01-01T00:00:00.000Z',asset='/samples/qa.png';
const image={id:'qa-layer',type:'image',name:'QA image',visible:true,locked:false,src:asset,designId:'qa-design',x:.25,y:.25,width:.2,height:.2,rotation:0};
const textLayer={id:'qa-text',type:'text',name:'QA accompanying text',visible:true,locked:false,text:'Giữ nguyên',font:'Lora',weight:700,sizePt:12,color:'#292d27',align:'center',tracking:0,x:.6,y:.6,width:.2,height:.2,rotation:0};

function context(draft,side){
 const catalog=draft.catalog,surfaces=catalog?.typeSnapshot.surfaces??[];
 const availableViews=callback('availableViews',{surfaces,draft})();
 const selectedSurface=value('selectedSurface',{surfaces,catalog}),staleSurfaceSelection=value('staleSurfaceSelection',{catalog,selectedSurface});
 const currentSide=value('currentSide',{side,selectedSurface,availableViews});
 const surface=callback('surface',{catalog,currentSide,staleSurfaceSelection,resolvePrintSurface})();
 const layout=callback('layout',{catalog,surface,getSurfaceLayout,draft})();
 const layers=callback('layers',{catalog,layout,layersFromLayout,legacyLayers,draft,currentSide})();
 const shownLayers=callback('shownLayers',{catalog,layout,layers,layersForColor,draft})();
 const deleteOwner=value('deleteOwner',{draft,surface,currentSide,deleteToastOwner});
 const layerFitSurfaces=callback('layerFitSurfaces',{catalog,surface})();const imageFitSurfaces=callback('imageFitSurfaces',{catalog,surface})();
 const exportSize=value('exportSize',{surface,surfaceExportSize,draft});
 const zoneWidthMm=value('zoneWidthMm',{surface,exportSize}),zoneHeightMm=value('zoneHeightMm',{surface,exportSize});
 const printAspect=value('printAspect',{zoneWidthMm,zoneHeightMm});
 const fit=callback('fitLayer',{fitCanvasLayer,fitLayerToSurfaces,layerFitSurfaces,imageFitSurfaces});
 const fitResize=callback('fitResizedLayer',{fitCanvasResizedLayer,fitLayerToSurfaces,layerFitSurfaces,imageFitSurfaces});
 return {draft,side,catalog,surfaces,currentSide,surface,layout,layers,shownLayers,deleteOwner,layerFitSurfaces,imageFitSurfaces,printAspect,fit,fitResize};
}
function fixture(name,opts={}){
 const t=createProductType('tshirt','type-'+name,'QA');t.createdAt=stamp;t.updatedAt=stamp;t.colors=t.colors.slice(0,1);t.sizes=t.sizes.slice(0,opts.multi?3:1);
 t.combinations=t.colors.flatMap(c=>t.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 t.surfaces=t.surfaces.map(s=>({...s,widthMm:200,heightMm:200,safeInsetMm:10,handleGapMm:0}));
 if(opts.multi){for(let i=1;i<3;i++)t.sizes[i].surfaceOverrides=Object.fromEntries(t.surfaces.map(s=>[s.id,{widthMm:i===1?100:80,heightMm:i===1?100:80}]));}
 let p=createCatalogProduct(t,{id:'qa-design',title:'QA',imageUrl:asset,createdAt:stamp},{id:'product-'+name});p.createdAt=stamp;p.revision=7;
 if(opts.legacy){const {catalog,...old}=p;return {...old,exportWidth:1200,exportHeight:1200,artworkUrl:asset,backArtworkUrl:asset,placement:geo(image),backPlacement:geo(image)};}
 if(opts.multi)p.catalog.variants[2].enabled=false;
 assert.equal(p.catalog.layouts.length,2);
 p.catalog.layouts=p.catalog.layouts.map((row,i)=>{
  const a={...image,x:i?.5:.25,locked:!!opts.locked};const chosen=opts.text?{...textLayer,id:image.id,x:a.x,y:.25,locked:a.locked}:a;
  const companion=opts.text?{...image,id:textLayer.id,x:.65,y:.65}:textLayer;
  return layoutWithLayers(row,[chosen,companion]);
 });
 p=syncCatalogProduct(p,p.catalog);assert.strictEqual(validateCatalogProduct(p),p);return p;
}
function mutateSource(p,side,kind){
 const ctx=context(p,side);assert.ok(ctx.catalog&&ctx.surface&&ctx.layers.length===2);
 const rows=ctx.layers.flatMap((l,i)=>i!==0?[l]:kind==='removed'?[]:[{...l,...(kind==='hidden'?{visible:false}:kind==='new-locked'?{locked:true,x:.32}: {x:.32,y:.29,width:.24,height:.22,rotation:15})}]);
 const layouts=ctx.catalog.layouts.map(l=>l.surfaceId===ctx.surface.id?layoutWithLayers(l,rows):l);
 const next=syncCatalogProduct({...p,revision:p.revision+1},{...ctx.catalog,layouts});assert.strictEqual(validateCatalogProduct(next),next);return next;
}
function harness(name,opts={}){
 const original=fixture(name,opts),originalCopy=plain(original),sourceRevisionRef={current:original.revision},uploadSourceEpochRef={current:0},localEditGenerationRef={current:3};
 let current=original,side=opts.side??'front',ctx=context(current,side),selected=ctx.layers[0]?.id??'',dragging=false,dirty=false,message='existing message',saveState='idle',externalConflict=false,undoDelete=null;
 const pastSeed=Array.from({length:40},(_,i)=>({...original,id:'past-'+i,title:'prior '+i})),futureSeed=[{...original,id:'future-1'},{...original,id:'future-2'}];
 let past=pastSeed,future=futureSeed,seq=0,stageNum=0,nodeNum=0;const models=new Map();const events=[],setterCalls=[],patchCalls=[],layerWrites=[],notices=[],styleWrites=[],rafTrace=[],captures=[],classTrace=[],nodes=[],stages=[],pending=new Map(),frames=new Map();
 const dragRef={current:null},rafRef={current:0},nodeRefs={current:new Map()};
 function style(name,seed){return new Proxy({...seed},{set(obj,key,value){styleWrites.push([name,key,value]);obj[key]=value;return true}})}
 function newStage(){const label='stage-'+(++stageNum),classes=new Set();const obj={label,classes,getBoundingClientRect:()=>({left:10,top:20,width:500,height:500}),classList:{add(k){classTrace.push([label,'add',k]);classes.add(k)},remove(k){classTrace.push([label,'remove',k]);classes.delete(k)}}};stages.push(obj);return obj}
 const stageRef={current:newStage()},guideXRef={current:{style:style('guideX',{opacity:'0'})}},guideYRef={current:{style:style('guideY',{opacity:'0'})}};
 function newNode(l,i){const label='node-'+(++nodeNum),obj={label,id:l.id,style:style(label,{...boxStyle(l,i),willChange:''})};nodes.push(obj);return obj}
 function register(l,node){expr(attribute(layerComponent,'register'),{nodeRefs,layer:l})(node)}
 function layoutNodes(previous,replace=false){
  for(const l of previous??[])if(!ctx.shownLayers.some(k=>k.id===l.id&&k.visible!==false)||replace)register(l,null);
  for(const [i,l] of ctx.shownLayers.entries())if(l.visible!==false){
   let node=nodeRefs.current.get(l.id);if(!node){node=newNode(l,i);register(l,node);}
   else if(previous){const prev=previous.find(k=>k.id===l.id&&k.visible!==false);if(prev){const old=boxStyle(prev,i),next=boxStyle(l,i);for(const key of Object.keys(next))if(old[key]!==next[key])node.style[key]=next[key];}}
  }
 }
 layoutNodes();
 const state=()=>({current,side,selected,dragging,dirty,message,saveState,externalConflict,undoDelete,pastCount:past.length,futureCount:future.length,pastHash:hash(past),futureHash:hash(future),draftHash:hash(current),generation:localEditGenerationRef.current,sourceRevision:sourceRevisionRef.current,sourceEpoch:uploadSourceEpochRef.current});
 function set(name,v){setterCalls.push([name,typeof v==='function'?'updater':name==='draft'?{draftHash:hash(v)}:v===undefined?'undefined':v]);switch(name){case 'draft':current=v;break;case 'side':side=v;break;case 'selected':selected=v;break;case 'dragging':dragging=v;break;case 'dirty':dirty=v;break;case 'message':message=v;break;case 'saveState':saveState=v;break;case 'externalConflict':externalConflict=v;break;case 'undoDelete':undoDelete=v;break;case 'past':past=typeof v==='function'?v(past):v;break;case 'future':future=typeof v==='function'?v(future):v;break;default:assert.fail(name)}}
 const setters={setDraft:v=>set('draft',v),setPast:v=>set('past',v),setFuture:v=>set('future',v),setSide:v=>set('side',v),setSelectedId:v=>set('selected',v),setDragging:v=>set('dragging',v),setDirty:v=>set('dirty',v),setMessage:v=>set('message',v),setSaveState:v=>set('saveState',v),setExternalConflict:v=>set('externalConflict',v),setUndoDelete:v=>set('undoDelete',v)};
 const requestAnimationFrame=f=>{const n=++seq;pending.set(n,f);frames.set(n,f);rafTrace.push(['request',n]);return n};
 const cancelAnimationFrame=n=>{rafTrace.push(['cancel',n]);pending.delete(n)};
 let callbacks={};
 function render(previous=undefined,replace=false){
  ctx=context(current,side);layoutNodes(previous,replace);const {draft,catalog,surface,layers,shownLayers,deleteOwner,printAspect,imageFitSurfaces,fit,fitResize,currentSide,surfaces}=ctx;
  const pushHistory=callback('pushHistory',{draft,...setters});
  const applyDraft=callback('applyDraft',{pushHistory,localEditGenerationRef,...setters});
  const updateCatalog=callback('updateCatalog',{draft,syncCatalogProduct,assertCalendarRasterBudget,applyDraft,onNotify:(...x)=>notices.push(x)});
  const updateLayout=callback('updateLayout',{catalog,surface,draft,getSurfaceLayout,updateCatalog});
  const realWrite=callback('writeLayers',{catalog,surface,updateLayout,draft,currentSide,applyDraft,imageFitSurfaces,layoutWithLayers,fitLayerToSurfaces});
  const realPatch=callback('patchLayer',{layers,printAspect,fitLayer:fit,writeLayers:(next,history)=>{layerWrites.push({next:plain(next),history});realWrite(next,history)}});
  const patchLayer=(...x)=>{patchCalls.push(plain(x));realPatch(...x)};
  const b={...setters,stageRef,nodeRefs,guideXRef,guideYRef,dragRef,rafRef,deleteOwner,shownLayers,layers,patchLayer,requestAnimationFrame,cancelAnimationFrame,fitLayer:fit,fitResizedLayer:fitResize,printAspect,snapLayer,resizeLayer,snapEnabled:true,display:{rotateSnap:15,snapPx:8}};
  const paint=callback('paint',b),beginDrag=callback('beginDrag',b),moveDrag=callback('moveDrag',{...b,paint}),endDrag=callback('endDrag',b);
  const cancelName=attribute(stage,'onPointerCancel').getText(source);
  const cancelDrag=cancelName==='cancelDrag'?callback('cancelDrag',b):undefined;
  callbacks={beginDrag,paint,updateCatalog,stageBindings:{moveDrag,endDrag,cancelDrag},faceBindings:{catalog,surfaces,updateCatalog,...setters}};
 }
 render();
 function ptr(type,pointerId,x,y,extra={}){const record={type,pointerId,x,y,shiftKey:false,altKey:false,prevent:0,stop:0,captured:[],...extra};events.push(record);return {type,pointerId,clientX:10+x*500,clientY:20+y*500,shiftKey:record.shiftKey,altKey:record.altKey,preventDefault(){record.prevent++},stopPropagation(){record.stop++},currentTarget:{setPointerCapture(id){captures.push(id);record.captured.push(id)}}}}
 function dispatch(prop,pointerId=7,x=.35,y=.35,extra={}){const type=({onPointerMove:'pointermove',onPointerUp:'pointerup',onPointerCancel:'pointercancel'})[prop];expr(attribute(stage,prop),callbacks.stageBindings)(ptr(type,pointerId,x,y,extra))}
 function backgroundDown(pointerId=99,x=.88,y=.83){const event=ptr('pointerdown',pointerId,x,y);event.currentTarget=stageRef.current;event.target=stageRef.current;expr(attribute(stage,'onPointerDown'),{setSelectedId:setters.setSelectedId})(event)}
 function begin(mode='move'){const l=ctx.shownLayers[0];assert.ok(l);const x=mode==='e'?l.x+l.width:l.x+l.width/2,y=mode==='rotate'?l.y:l.y+l.height/2;const opening=mode==='move'?box:mode==='rotate'?rotator:grip;
  expr(attribute(opening,'onPointerDown'),{onBegin:callbacks.beginDrag,onSelect:()=>setters.setSelectedId(l.id),layer:l,handle:mode})(ptr('pointerdown',7,x,y));}
 function move(mode='move',id=7,extra={}){const base=dragRef.current?.base??ctx.shownLayers[0];let x,y;
  if(mode==='move'){x=base.x+base.width/2+.15;y=base.y+base.height/2+.15}
  else if(mode==='e'){x=base.x+base.width+.10;y=base.y+base.height/2}
  else {x=base.x+base.width/2+.10;y=base.y+base.height/2-.10}
  dispatch('onPointerMove',id,x,y,extra);
 }
 function flush(){const id=rafRef.current;assert.ok(id&&pending.has(id));const cb=pending.get(id);pending.delete(id);rafTrace.push(['paint',id]);cb();}
 function late(id){assert.ok(id&&frames.has(id)&&!pending.has(id));rafTrace.push(['late-test',id]);frames.get(id)();}
 function adopt(kind){
  const old=ctx.shownLayers,product=kind==='product'?fixture(name+'-new'):mutateSource(current,side,kind);
  const b={product,draft:current,dirty,sourceRevisionRef,uploadSourceEpochRef,sanitizeProduct,...setters};
  expr(kind==='product'?startEffect:revisionEffect,b)();
  assert.deepEqual(current,sanitizeProduct(product));render(old);
 }
 function face(){const old=ctx.shownLayers;expr(attribute(faceComponent,'onChange'),callbacks.faceBindings)('back');assert.equal(side,'back');render(old);assert.equal(ctx.currentSide,'back');}
 function replace(kind){const old=ctx.shownLayers;if(kind==='stage')stageRef.current=newStage();render(old,true);}
 function snapshot(){
  const {current:record,...s}=state(),d=dragRef.current;models.set(s.draftHash,plain(record));return plain({...s,owner:ctx.deleteOwner,layers:ctx.layers,shown:ctx.shownLayers,active:d?{id:d.id,pointerId:d.pointerId,mode:d.mode,base:d.base,next:d.next}:null,stage:stageRef.current.label,stageClasses:stages.map(n=>[n.label,[...n.classes]]),mapped:[...nodeRefs.current].map(([id,n])=>[id,n.label]),nodes:nodes.map(n=>[n.label,n.id,{...n.style}]),guides:[guideXRef.current.style.opacity,guideYRef.current.style.opacity],raf:rafRef.current,pending:[...pending.keys()],counts:{setters:setterCalls.length,patch:patchCalls.length,writes:layerWrites.length,styles:styleWrites.length,raf:rafTrace.length,classes:classTrace.length,events:events.length}});
 }
 function modelState(){return {current,past,future,generation:localEditGenerationRef.current,dirty,message,saveState,externalConflict,undoDelete,sourceRevision:sourceRevisionRef.current,sourceEpoch:uploadSourceEpochRef.current}}
 function checkImmutable(){assert.deepEqual(original,originalCopy);assert.deepEqual(notices,[]);}
 function proof(name,kind,steps,before,final){
  console.log('CANCEL_PROOF '+JSON.stringify({name,kind,opts,steps,before,final,models:[...models],events,captures,patchCalls,layerWrites,setterCalls,styleWrites,rafTrace,classTrace,notices}));
 }
 return {begin,move,dispatch,backgroundDown,flush,late,adopt,face,replace,snapshot,state,modelState,checkImmutable,proof,get ctx(){return ctx},get patchCalls(){return patchCalls},get layerWrites(){return layerWrites},get setterCalls(){return setterCalls},get styleWrites(){return styleWrites},get rafTrace(){return rafTrace},get captures(){return captures},get events(){return events}};
}
function sameModel(a,b){assert.ok(a.current===b.current,'cancel must preserve current draft identity');assert.ok(a.past===b.past,'cancel must preserve past identity');assert.ok(a.future===b.future,'cancel must preserve future identity');for(const k of ['generation','dirty','message','saveState','externalConflict','undoDelete','sourceRevision','sourceEpoch'])assert.equal(a[k],b[k],k)}
function ended(s){assert.equal(s.active,null);assert.equal(s.dragging,false);assert.equal(s.raf,0);assert.deepEqual(s.pending,[]);for(const [,xs] of s.stageClasses)assert.ok(!xs.includes('is-dragging'));assert.deepEqual(s.guides,['0','0']);}
function modelWrites(h,start,n){assert.equal(h.patchCalls.length-start.counts.patch,n);assert.equal(h.layerWrites.length-start.counts.writes,n);const names=h.setterCalls.slice(start.counts.setters).map(x=>x[0]);assert.deepEqual(names.filter(x=>['past','future','draft','dirty','message'].includes(x)),n?['past','future','draft','dirty','message']:[]);}
function expectedCommit(ctx,next){
 const layer=ctx.layers.find(l=>l.id===next.id);assert.ok(layer);
 const rows=ctx.layers.map(l=>l===layer?ctx.fit({...l,...geo(next)},ctx.printAspect):l);
 if(ctx.catalog&&ctx.surface){const updated=layoutWithLayers(ctx.layout,rows);const layout={...updated,placement:fitLayerToSurfaces(updated.placement,ctx.imageFitSurfaces)};
  const layouts=ctx.catalog.layouts.map(l=>l.surfaceId===ctx.surface.id?layout:l);
  return {rows,product:syncCatalogProduct(ctx.draft,{...ctx.catalog,layouts})};}
 const l=rows.find(l=>l.type==='image'),placement=geo(l);
 return {rows,product:ctx.currentSide==='front'?{...ctx.draft,artworkUrl:l.src,designId:l.designId,placement}:{...ctx.draft,backArtworkUrl:l.src,backPlacement:placement}};
}
function committed(h,b,m,ctx,next){
 const e=expectedCommit(ctx,next),s=h.modelState();modelWrites(h,b,1);assert.deepEqual(h.patchCalls.at(-1),[next.id,geo(next),true]);assert.deepEqual(h.layerWrites.at(-1),{next:plain(e.rows),history:true});
 assert.deepEqual(s.current,e.product);assert.deepEqual(s.past,[...m.past.slice(-39),m.current]);assert.strictEqual(s.past.at(-1),m.current);assert.deepEqual(s.future,[]);assert.equal(s.generation,m.generation+1);assert.equal(s.dirty,true);assert.equal(s.message,'');if(ctx.catalog)assert.strictEqual(validateCatalogProduct(s.current),s.current);
}
function nodeStyle(s,label){return s.nodes.find(x=>x[0]===label)?.[2]}
function mapped(s,id){return s.mapped.find(x=>x[0]===id)?.[1]}
function assertStarted(h,mode,move=true,extra={}){
 const initial=h.snapshot();h.begin(mode);const down=h.snapshot();
 assert.ok(down.active);assert.equal(down.active.mode,mode);assert.equal(down.active.pointerId,7);assert.equal(down.dragging,true);assert.deepEqual(h.captures,[7]);assert.equal(h.events[0].prevent,1);assert.equal(h.events[0].stop,1);assert.equal(nodeStyle(down,mapped(down,down.active.id)).willChange,'transform');
 assert.equal(down.generation,initial.generation);assert.equal(down.draftHash,initial.draftHash);assert.equal(down.pastHash,initial.pastHash);assert.equal(down.futureHash,initial.futureHash);assert.equal(down.raf,0);
 if(!move)return {initial,down};
 h.move(mode,7,extra);const moved=h.snapshot();assert.ok(moved.raf);assert.deepEqual(moved.pending,[moved.raf]);assert.notDeepEqual(geo(moved.active.base),geo(moved.active.next));assert.equal(moved.draftHash,initial.draftHash);assert.equal(moved.generation,initial.generation);assert.equal(moved.pastHash,initial.pastHash);assert.equal(moved.futureHash,initial.futureHash);
 // Fixed central, unclamped geometry independent of the handler; no approximated UI coordinates.
 const g=geo(moved.active.base),expected=mode==='move'?{...g,x:.4,y:.4}:mode==='e'?{...g,width:.3,...(extra.shiftKey?{y:.2,height:.3}:{})}:{...g,rotation:45};
 assert.deepEqual(geo(moved.active.next),expected);
 return {initial,down,moved};
}
function paintWitness(h,mode,steps){h.flush();const s=h.snapshot();assert.equal(s.raf,0);assert.deepEqual(s.pending,[]);const l=s.active.next,label=mapped(s,l.id);assert.deepEqual(geomStyle(nodeStyle(s,label)),geomStyle(boxStyle(l)));assert.deepEqual(s.guides,mode==='move'?['1','1']:['0','0']);steps.painted=s;}
function finishCancel(h,name,kind,steps,{repeat=false,restore=true,late=false}={}){
 const b=h.snapshot(),m=h.modelState(),lease=b.active,oldLabel=mapped(steps.down,steps.down.active.id);steps.beforeCancel=b;h.dispatch('onPointerCancel');const after=h.snapshot();steps.afterCancel=after;
 if(late){assert.ok(b.raf);h.late(b.raf);steps.afterLate=h.snapshot();}
 if(repeat){h.dispatch('onPointerCancel');steps.afterRepeat=h.snapshot();h.dispatch('onPointerUp');steps.afterUp=h.snapshot();}
 const final=h.snapshot();h.checkImmutable();h.proof(name,kind,steps,b,final);
 sameModel(m,h.modelState());modelWrites(h,b,0);ended(after);ended(final);assert.equal(nodeStyle(after,oldLabel).willChange,'');
 if(b.raf)assert.deepEqual(h.rafTrace.slice(b.counts.raf,b.counts.raf+1),[['cancel',b.raf]]);
 if(restore){const authoritative=b.shown.find(l=>l.id===lease.id&&l.visible!==false);assert.ok(authoritative);const label=mapped(b,lease.id);assert.equal(label,oldLabel);assert.deepEqual(geomStyle(nodeStyle(after,label)),geomStyle(boxStyle(authoritative)));assert.equal(nodeStyle(after,label).zIndex,nodeStyle(b,label).zIndex);}
 else {for(const [id,label] of b.mapped){assert.deepEqual(geomStyle(nodeStyle(after,label)),geomStyle(nodeStyle(b,label)),id+' current owner untouched');}
  const writes=h.styleWrites.slice(b.counts.styles,after.counts.styles);assert.ok(!writes.some(([tag,key])=>tag===oldLabel&&styleKeys.includes(key)),'no stale old-node geometry write');}
 if(late){assert.deepEqual(steps.afterLate.nodes,after.nodes);assert.equal(steps.afterLate.counts.styles,after.counts.styles);}
 if(repeat){assert.ok(JSON.stringify(steps.afterRepeat)===JSON.stringify({...after,counts:{...after.counts,events:after.counts.events+1}}),'repeated cancel inert');assert.deepEqual(steps.afterUp.nodes,after.nodes);}
}
const targetCases=[
 ['cancel-move-pending','move',false,{}],['cancel-resize-pending','e',false,{}],['cancel-rotate-pending','rotate',false,{}],
 ['cancel-move-painted','move',true,{}],['cancel-resize-painted','e',true,{}],['cancel-rotate-painted','rotate',true,{}],
 ['cancel-shift-resize-text-multi','e',true,{multi:true,text:true,shift:true}],['cancel-legacy-front','move',true,{legacy:true}],
 ['cancel-legacy-back','move',false,{legacy:true,side:'back'}],
];
for(const [name,mode,painted,opts] of targetCases)test(name,()=>{const h=harness(name,opts),steps=assertStarted(h,mode,true,{shiftKey:!!opts.shift});if(painted)paintWitness(h,mode,steps);finishCancel(h,name,'active',steps,{late:!painted,repeat:name==='cancel-move-painted'});});
test('cancel-returned-to-start-before-second-paint',()=>{const name='cancel-returned-to-start-before-second-paint',h=harness(name),steps=assertStarted(h,'move');paintWitness(h,'move',steps);h.dispatch('onPointerMove',7,.35,.35);steps.returned=h.snapshot();assert.deepEqual(geo(steps.returned.active.next),geo(steps.returned.active.base));assert.ok(steps.returned.raf);finishCancel(h,name,'return-noop',steps,{late:true});});
test('foreign cancel cannot end active drag, same pointer up still commits',()=>{
 const name='foreign-cancel-active-then-up',h=harness(name),steps=assertStarted(h,'move'),b=h.snapshot(),m=h.modelState(),ctx=h.ctx;steps.beforeForeign=b;
 h.dispatch('onPointerCancel',99);const foreign=h.snapshot();steps.afterForeign=foreign;h.dispatch('onPointerUp');const final=h.snapshot();h.checkImmutable();h.proof(name,'foreign',steps,b,final);
 assert.ok(JSON.stringify(foreign)===JSON.stringify({...b,counts:{...b.counts,events:b.counts.events+1}}),'foreign cancel performs no state/style/RAF change');committed(h,b,m,ctx,b.active.next);ended(final);
});
for(const kind of ['newer','face','product','node','stage','hidden','removed','new-locked'])test('cancel-after-'+kind,()=>{
 const name='cancel-after-'+kind,h=harness(name),steps=assertStarted(h,'move');paintWitness(h,'move',steps);
 if(kind==='face')h.face();else if(kind==='node'||kind==='stage')h.replace(kind);else h.adopt(kind);
 steps.contextChanged=h.snapshot();
 if(['face','product'].includes(kind))assert.notEqual(steps.contextChanged.owner,steps.down.owner);
 else assert.equal(steps.contextChanged.owner,steps.down.owner);
 if(kind==='node'||kind==='stage')assert.notEqual(mapped(steps.contextChanged,steps.down.active.id),mapped(steps.down,steps.down.active.id));
 if(kind==='hidden'||kind==='removed')assert.equal(mapped(steps.contextChanged,steps.down.active.id),undefined);
 if(kind==='newer'||kind==='new-locked')assert.notDeepEqual(geo(steps.contextChanged.layers[0]),geo(steps.down.active.base));
 finishCancel(h,name,'context-'+kind,steps,{restore:kind==='newer'||kind==='new-locked'});
});
test('unknown cancel without active lease is inert',()=>{const name='no-active-cancel',h=harness(name),b=h.snapshot(),m=h.modelState();h.dispatch('onPointerCancel',99);const f=h.snapshot();h.checkImmutable();h.proof(name,'no-active',{},b,f);sameModel(m,h.modelState());assert.ok(JSON.stringify(f)===JSON.stringify({...b,counts:{...b.counts,events:b.counts.events+1}}),'inactive cancel must do nothing');});
test('locked layer only selects, cancel cannot start or mutate a lease',()=>{const name='locked-cancel',h=harness(name,{locked:true}),initial=h.snapshot();h.begin();const b=h.snapshot(),m=h.modelState();assert.equal(b.active,null);assert.deepEqual(h.captures,[]);assert.equal(h.events[0].prevent,0);assert.equal(h.events[0].stop,0);h.dispatch('onPointerCancel');const f=h.snapshot();h.checkImmutable();h.proof(name,'locked',{initial},b,f);sameModel(m,h.modelState());assert.ok(JSON.stringify(f)===JSON.stringify({...b,counts:{...b.counts,events:b.counts.events+1}}),'inactive cancel must do nothing');});
test('active untouched cancellation clears lease without changing model',()=>{const name='cancel-untouched',h=harness(name),steps=assertStarted(h,'move',false);finishCancel(h,name,'untouched',steps);});
for(const [name,mode,painted,opts] of [
 ['up-move-pending','move',false,{}],['up-resize-pending','e',false,{}],['up-rotate-pending','rotate',false,{}],
 ['up-move-painted','move',true,{}],['up-resize-painted','e',true,{}],['up-rotate-painted','rotate',true,{}],
 ['up-shift-resize-text-multi','e',true,{multi:true,text:true,shift:true}],['up-legacy-front','move',true,{legacy:true}],['up-legacy-back','move',false,{legacy:true,side:'back'}]
])test(name,()=>{const h=harness(name,opts),steps=assertStarted(h,mode,true,{shiftKey:!!opts.shift});if(painted)paintWitness(h,mode,steps);const b=h.snapshot(),m=h.modelState(),ctx=h.ctx;h.dispatch('onPointerUp');const after=h.snapshot();committed(h,b,m,ctx,b.active.next);ended(after);h.dispatch('onPointerUp');const f=h.snapshot();assert.equal(f.generation,after.generation);assert.equal(f.draftHash,after.draftHash);h.checkImmutable();h.proof(name,'ordinary-up',{...steps,after},b,f);});
test('ordinary no-movement up and ignored foreign move preserve prior history',()=>{const name='untouched-up-foreign-move',h=harness(name),steps=assertStarted(h,'move',false);const before=h.snapshot(),m=h.modelState();h.move('move',99);const foreign=h.snapshot();assert.deepEqual(foreign,{...before,counts:{...before.counts,events:before.counts.events+1}});h.dispatch('onPointerUp');const f=h.snapshot();sameModel(m,h.modelState());modelWrites(h,before,0);ended(f);h.checkImmutable();h.proof(name,'untouched-up',{...steps,foreign},before,f);});
test('stage pointers and separate rotation slider remain wired by actual source',()=>{
 assert.equal(attribute(stage,'onPointerMove').getText(source),'moveDrag');assert.equal(attribute(stage,'onPointerUp').getText(source),'endDrag');
 assert.ok(['endDrag','cancelDrag'].includes(attribute(stage,'onPointerCancel').getText(source)));
 for(const frag of ['onPointerUp={finishPointer}','onPointerCancel={finishPointer}','onLostPointerCapture={finishPointer}'])assert.ok(rotationField.getText(source).includes(frag));
});


// A different pointer may release on the stage while the captured pointer still owns a geometry lease.
// All prior tests and their proof names remain the original assertions above.
const releaseCases=[
 ['foreign-up-move-pending','move',false,{}],['foreign-up-move-painted','move',true,{}],
 ['foreign-up-resize-pending','e',false,{}],['foreign-up-resize-painted','e',true,{}],
 ['foreign-up-rotate-pending','rotate',false,{}],['foreign-up-rotate-painted','rotate',true,{}],
 ['foreign-up-shift-text-multi','e',true,{multi:true,text:true,shift:true}],
 ['foreign-up-legacy-front','move',true,{legacy:true}],['foreign-up-legacy-back','move',false,{legacy:true,side:'back'}],
 ['foreign-up-untouched-continue','move',false,{untouched:true}],
 ['foreign-up-untouched-release','move',false,{untouched:true,continue:false}],
 ['foreign-up-return-start','move',true,{returnStart:true}],
 ['foreign-up-repeated','move',true,{repeat:true}],
 ['foreign-up-then-cancel-pending','move',false,{cancel:true,continue:false}],
 ['foreign-up-then-cancel-painted','rotate',true,{cancel:true,continue:false}],
];
function eventOnly(snapshot,count=1){return {...snapshot,counts:{...snapshot.counts,events:snapshot.counts.events+count}};}
function continueOwner(h,mode,opts){
 const b=h.ctx.shownLayers[0];let x=b.x+b.width/2,y=b.y+b.height/2;
 if(mode==='move'){x+=.22;y+=.08;}else if(mode==='e'){x=b.x+b.width+.16;}else{x+=.14;}
 h.dispatch('onPointerMove',7,x,y,{altKey:true,shiftKey:!!opts.shift});
}
function expectedContinued(base,mode,opts){const g=geo(base);return mode==='move'?{...g,x:.47,y:.33}:mode==='e'?{...g,width:.36,...(opts.shift?{y:.17,height:.36}:{})}:{...g,rotation:90};}
function releaseScenario(name,mode,painted,opts,deliverForeign){
 const h=harness(name,opts),steps=assertStarted(h,mode,!opts.untouched,{shiftKey:!!opts.shift});
 if(painted)paintWitness(h,mode,steps);
 if(opts.returnStart){h.dispatch('onPointerMove',7,.35,.35);steps.returned=h.snapshot();assert.deepEqual(geo(steps.returned.active.next),geo(steps.returned.active.base));assert.ok(steps.returned.raf);}
 const beforeBackground=h.snapshot();steps.beforeBackground=beforeBackground;const foreignIds=opts.repeat?[99,100]:[99];
 for(const id of foreignIds)h.backgroundDown(id);
 const before=h.snapshot(),m=h.modelState(),ctx=h.ctx;steps.beforeForeign=before;
 assert.equal(before.selected,'');const expectedBackground={...beforeBackground,selected:'',counts:{...beforeBackground.counts,events:beforeBackground.counts.events+foreignIds.length,setters:beforeBackground.counts.setters+foreignIds.length}};
 assert.deepEqual(before,expectedBackground,'actual background down only clears selection');
 assert.deepEqual(h.events.slice(-foreignIds.length).map(e=>[e.type,e.pointerId,e.prevent,e.stop,e.captured]),foreignIds.map(id=>['pointerdown',id,0,0,[]]));
 steps.afterForeign=[];
 for(const id of foreignIds){if(deliverForeign)h.dispatch('onPointerUp',id,.88,.83);steps.afterForeign.push(h.snapshot());}
 // Validate the old premature commit or no-op against the same real model before owner continuation.
 if(deliverForeign&&!steps.afterForeign[0].active){
  ended(steps.afterForeign[0]);
  if(JSON.stringify(geo(before.active.next))===JSON.stringify(geo(before.active.base))){sameModel(m,h.modelState());modelWrites(h,before,0);}
  else committed(h,before,m,ctx,before.active.next);
 }
 if(opts.continue!==false){continueOwner(h,mode,opts);steps.continued=h.snapshot();if(steps.continued.raf){h.flush();}steps.continuedPaint=h.snapshot();}
 const beforeOwner=h.snapshot();steps.beforeOwner=beforeOwner;
 // The separately run no-foreign reference must be a real continuing lease, not a fabricated final row.
 if(!deliverForeign){
  sameModel(m,h.modelState());assert.ok(beforeOwner.active&&beforeOwner.active.pointerId===7&&beforeOwner.dragging);
  if(opts.continue!==false){assert.deepEqual(geo(beforeOwner.active.next),expectedContinued(beforeOwner.active.base,mode,opts));assert.deepEqual(geomStyle(nodeStyle(beforeOwner,mapped(beforeOwner,beforeOwner.active.id))),geomStyle(boxStyle(beforeOwner.active.next)));}
 }
 h.dispatch(opts.cancel?'onPointerCancel':'onPointerUp',7);const final=h.snapshot();steps.afterOwner=final;h.checkImmutable();
 if(!deliverForeign){
  if(opts.cancel||opts.untouched&&opts.continue===false){sameModel(m,h.modelState());modelWrites(h,beforeOwner,0);}
  else committed(h,beforeOwner,m,ctx,beforeOwner.active.next);
  ended(final);assert.equal(nodeStyle(final,mapped(final,beforeOwner.active.id)).willChange,'');
  if(opts.cancel)assert.deepEqual(geomStyle(nodeStyle(final,mapped(final,beforeOwner.active.id))),geomStyle(boxStyle(beforeOwner.shown.find(l=>l.id===beforeOwner.active.id))));
 }
 return {h,steps,before,final,foreignIds};
}
for(const [name,mode,painted,opts] of releaseCases)test(name,()=>{
 const actual=releaseScenario(name,mode,painted,opts,true),reference=releaseScenario(name,mode,painted,opts,false),n=actual.foreignIds.length;
 // Emit both whole records before any desired-result assertion, so the first old raw failure is preserved.
 actual.h.proof(name,'foreign-up',actual.steps,actual.before,actual.final);
 reference.h.proof(name+':reference','foreign-up-reference',reference.steps,reference.before,reference.final);
 assert.deepEqual(actual.before,reference.before);
 for(const [i,a] of actual.steps.afterForeign.entries())assert.deepEqual(a,eventOnly(actual.before,i+1),'foreign release must preserve the entire active lease and every non-event boundary');
 for(const k of ['continued','continuedPaint','beforeOwner','afterOwner'])if(k in reference.steps)assert.deepEqual(actual.steps[k],eventOnly(reference.steps[k],n),k+' exact continued owner trajectory');
 assert.deepEqual(actual.final,eventOnly(reference.final,n));
 assert.deepEqual(actual.h.events.filter(e=>!(e.type==='pointerup'&&actual.foreignIds.includes(e.pointerId))),reference.h.events);
 for(const key of ['captures','patchCalls','layerWrites','setterCalls','styleWrites','rafTrace'])assert.deepEqual(actual.h[key],reference.h[key],key);
});
const releaseControls=['foreign-up-no-active','foreign-up-locked','foreign-up-after-owner-release','foreign-up-after-owner-cancel'];
for(const name of releaseControls)test(name,()=>{
 const opts=name==='foreign-up-locked'?{locked:true}:{},h=harness(name,opts),steps={initial:h.snapshot()};
 if(name==='foreign-up-locked'){h.begin();steps.locked=h.snapshot();assert.equal(steps.locked.active,null);assert.deepEqual(h.captures,[]);assert.equal(h.events[0].prevent,0);assert.equal(h.events[0].stop,0);}
 if(name.startsWith('foreign-up-after-owner')){Object.assign(steps,assertStarted(h,'move'));paintWitness(h,'move',steps);const b=h.snapshot(),m=h.modelState(),ctx=h.ctx;
  h.dispatch(name.endsWith('cancel')?'onPointerCancel':'onPointerUp',7);steps.ownerFinished=h.snapshot();ended(steps.ownerFinished);
  if(name.endsWith('cancel')){sameModel(m,h.modelState());modelWrites(h,b,0);}else committed(h,b,m,ctx,b.active.next);
 }
 h.backgroundDown(99);const b=h.snapshot(),m=h.modelState();assert.equal(b.active,null);assert.equal(b.selected,'');h.dispatch('onPointerUp',99,.88,.83);const f=h.snapshot();h.checkImmutable();h.proof(name,'foreign-up-inactive-control',steps,b,f);
 sameModel(m,h.modelState());modelWrites(h,b,0);ended(f);assert.deepEqual(f,{...b,counts:{...b.counts,setters:b.counts.setters+1,styles:b.counts.styles+2,classes:b.counts.classes+1,events:b.counts.events+1}},'existing no-active cleanup unchanged');
});
