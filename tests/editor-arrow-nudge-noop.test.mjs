import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createCatalogProduct,createProductType,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarPageOrder} from '../shared/calendar.mjs';
import {fitLayer as fitCanvasLayer,fitLayerToSurfaces,layersFromLayout,layoutWithLayers,resolvePrintSurface} from '../shared/print-layout.mjs';
const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function one(pred,name){const found=[];function visit(n){if(pred(n))found.push(n);ts.forEachChild(n,visit)}visit(source);assert.equal(found.length,1,name);return found[0];}
function run(text,result,bindings={}){const out=ts.transpileModule(text+'\nreturn '+result+';',{compilerOptions:{target:ts.ScriptTarget.ES2022},reportDiagnostics:true});assert.deepEqual(out.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),out.outputText)(...Object.values(bindings));}
function decl(name,bindings={}){return run(one(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(source),name,bindings);}
function init(name){return one(n=>ts.isVariableDeclaration(n)&&n.name.getText(source)===name,name).initializer;}
function callback(name,bindings={}){const n=init(name);assert.ok(ts.isCallExpression(n));assert.ok(['useCallback','useMemo'].includes(n.expression.getText(source)));return run('const result = '+n.arguments[0].getText(source)+';','result',bindings);}
function value(name,bindings={}){return run('const result = '+init(name).getText(source)+';','result',bindings);}
const legacyLayers=decl('legacyLayers'),getSurfaceLayout=decl('getSurfaceLayout'),surfaceExportSize=decl('surfaceExportSize');
const sync=decl('syncCatalogProduct',{getSurfaceLayout,surfaceExportSize,resolvePrintSurface});
const budget=decl('assertCalendarRasterBudget',{calendarPageOrder,resolvePrintSurface,surfaceExportSize});
const geo=x=>Object.fromEntries(['x','y','width','height','rotation'].map(k=>[k,x[k]]));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stamp='2027-01-01T00:00:00.000Z',asset='/samples/qa.png';
const image={id:'image',type:'image',name:'QA image',visible:true,locked:false,src:asset,designId:'qa-design',x:.3,y:.3,width:.2,height:.2,rotation:0};
const txt={id:'text',type:'text',name:'QA text',visible:true,locked:false,text:'Giữ nguyên',font:'Lora',weight:700,sizePt:12,color:'#292d27',align:'center',tracking:0,x:.3,y:.3,width:.2,height:.2,rotation:0};
function fitContext(draft,currentSide){
 const catalog=draft.catalog;
 const surface=catalog?resolvePrintSurface(catalog,currentSide,catalog.selectedSurfaceId):undefined;
 const layerFitSurfaces=callback('layerFitSurfaces',{catalog,surface})();const imageFitSurfaces=callback('imageFitSurfaces',{catalog,surface})();
 const exportSize=surface?surfaceExportSize(surface):{width:draft.exportWidth??1800,height:draft.exportHeight??2400};
 const zoneWidthMm=surface?.widthMm??Math.round(exportSize.width/300*25.4),zoneHeightMm=surface?.heightMm??Math.round(exportSize.height/300*25.4);
 const printAspect=value('printAspect',{zoneWidthMm,zoneHeightMm});
 const fit=callback('fitLayer',{fitLayerToSurfaces,fitCanvasLayer,layerFitSurfaces,imageFitSurfaces});
 return {catalog,surface,layerFitSurfaces,imageFitSurfaces,printAspect,fit};
}
function fixture(name,{x=.3,y=.3,width=.2,height=.2,rotation=0,multi=false,text=false,legacy='',locked=false,noLayers=false,unrounded=false}={}){
 const t=createProductType('tshirt','type-'+name,'QA');t.createdAt=stamp;t.updatedAt=stamp;t.colors=t.colors.slice(0,1);t.sizes=t.sizes.slice(0,multi?3:1);
 t.combinations=t.colors.flatMap(c=>t.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 t.surfaces=t.surfaces.map(s=>({...s,widthMm:200,heightMm:200,safeInsetMm:10,handleGapMm:0}));
 if(multi){for(let i=1;i<3;i++)t.sizes[i].surfaceOverrides=Object.fromEntries(t.surfaces.map(s=>[s.id,{widthMm:i===1?100:80,heightMm:i===1?100:80}]));}
 let p=createCatalogProduct(t,{id:'qa-design',title:'QA',imageUrl:asset,createdAt:stamp},{id:'product-'+name});p.createdAt=stamp;
 const currentSide=legacy==='back'?'back':'front';
 const requested={x,y,width,height,rotation};
 if(legacy){const {catalog,...old}=p;p={...old,exportWidth:1200,exportHeight:1200,artworkUrl:asset,backArtworkUrl:asset};const g=geo(fitCanvasLayer({...image,...requested},1));if(unrounded)g.width=width;p.placement=currentSide==='front'?g:geo(image);p.backPlacement=currentSide==='back'?g:geo(image);if(noLayers){p.artworkUrl='';p.backArtworkUrl='';}return {p,currentSide,id:'legacy-'+currentSide};}
 if(multi)p.catalog.variants[2].enabled=false;
 const ctx=fitContext(p,currentSide);
 const target=ctx.fit({...text?txt:image,...requested,locked},ctx.printAspect);
 const companion=ctx.fit({...text?image:txt,x:.4,y:.4},ctx.printAspect);
 const rows=text?[companion,target]:[target,companion];
 const i=p.catalog.layouts.findIndex(z=>z.surfaceId===ctx.surface.id);assert.ok(i>=0);
 p.catalog.layouts[i]=layoutWithLayers(p.catalog.layouts[i],rows);
 p=sync(p,p.catalog);assert.strictEqual(validateCatalogProduct(p),p);
 return {p,currentSide,id:target.id};
}
function harness(name,opts={}){
 const {p:draft,currentSide,id}=fixture(name,opts);
 const before=structuredClone(draft),ctx=fitContext(draft,currentSide),{catalog,surface,printAspect,imageFitSurfaces}=ctx;
 const layers=catalog&&surface?layersFromLayout(getSurfaceLayout(catalog,surface.id,draft)):legacyLayers(draft,currentSide);
 const selectedId=opts.noSelected?'missing':id,selected=value('selected',{layers,selectedId});
 const initialPast=Array.from({length:40},(_,i)=>({...draft,id:'past-'+i,title:'past '+i}));
 const initialFuture=[{...draft,id:'future-1'},{...draft,id:'future-2'}];
 let past=initialPast,future=initialFuture,current=draft,dirty=false,message='previous';const generation={current:0};
 const stateWrites=[],layerWrites=[],fitCalls=[],notices=[],keys=[];
 const pushHistory=callback('pushHistory',{draft,setPast:fn=>{past=fn(past);stateWrites.push('past')},setFuture:x=>{future=x;stateWrites.push('future')}});
 const applyDraft=callback('applyDraft',{pushHistory,localEditGenerationRef:generation,setDraft:x=>{current=x;stateWrites.push('draft')},setDirty:x=>{dirty=x;stateWrites.push('dirty')},setMessage:x=>{message=x;stateWrites.push('message')}});
 const updateCatalog=callback('updateCatalog',{draft,syncCatalogProduct:sync,assertCalendarRasterBudget:budget,applyDraft,onNotify:(...x)=>notices.push(x)});
 const updateLayout=callback('updateLayout',{catalog,surface,draft,getSurfaceLayout,updateCatalog});
 const realWrite=callback('writeLayers',{catalog,surface,updateLayout,draft,currentSide,applyDraft,imageFitSurfaces,layoutWithLayers,fitLayerToSurfaces});
 const patchLayer=callback('patchLayer',{layers,printAspect,fitLayer:(l,a)=>{const v=ctx.fit(l,a);fitCalls.push({requested:l,fitted:v});return v},writeLayers:(next,history)=>{layerWrites.push({next,history,identity:next.map((l,i)=>l===layers[i])});realWrite(next,history)}});
 const handler=decl('onKeyDown',{confirmBack:!!opts.confirmBack,tab:opts.tab??'design',selected,patchLayer,removeLayer:x=>keys.push(['remove',x]),redo:()=>keys.push(['redo']),undo:()=>keys.push(['undo'])});
 function key(k,extra={}){let prevent=0;handler({key:k,shiftKey:false,ctrlKey:false,metaKey:false,target:{tagName:'DIV',isContentEditable:false},...extra,preventDefault(){prevent++}});return prevent;}
 return {draft,before,layers,selected,ctx,initialPast,initialFuture,layerWrites,fitCalls,notices,keys,patchLayer,key,get state(){return {current,past,future,dirty,message,generation:generation.current,stateWrites}}};
}
const arrows={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
function expected(h,key,shift=false){
 const d=arrows[key],s=shift?.02:.005,l=h.selected;const want={...l,x:l.x+d[0]*s,y:l.y+d[1]*s};return {requested:want,fitted:h.ctx.fit(want,h.ctx.printAspect)};
}
function checks(h,writes,history=true){
 assert.deepEqual(h.draft,h.before,'source model immutable');assert.deepEqual(h.notices,[]);assert.equal(h.layerWrites.length,writes);
 const s=h.state;if(!writes){assert.equal(s.current,h.draft);assert.equal(s.past,h.initialPast);assert.equal(s.future,h.initialFuture);assert.deepEqual(s.stateWrites,[]);assert.equal(s.generation,0);assert.equal(s.dirty,false);assert.equal(s.message,'previous');return;}
 assert.equal(writes,1);const w=h.layerWrites[0];assert.equal(w.history,history);assert.equal(s.generation,1);assert.equal(s.dirty,true);assert.equal(s.message,'');assert.deepEqual(s.stateWrites,history?['past','future','draft','dirty','message']:['draft','dirty','message']);
 if(history){assert.deepEqual(s.past,[...h.initialPast.slice(1),h.draft]);assert.equal(s.past.at(-1),h.draft);assert.deepEqual(s.future,[]);}else{assert.equal(s.past,h.initialPast);assert.equal(s.future,h.initialFuture);}
 if(h.ctx.catalog){const after=s.current.catalog.layouts.find(l=>l.surfaceId===h.ctx.surface.id);assert.deepEqual(after.layers,w.next);assert.deepEqual(s.current.catalog.variants,h.draft.catalog.variants);assert.deepEqual(s.current.catalog.layouts.filter(l=>l.surfaceId!==h.ctx.surface.id),h.draft.catalog.layouts.filter(l=>l.surfaceId!==h.ctx.surface.id));assert.strictEqual(validateCatalogProduct(s.current),s.current);}
 else {const side=h.selected?.id==='legacy-back'?'backPlacement':'placement';assert.deepEqual(s.current[side],geo(w.next[0]));}
}
function verifyFit(h,e){
 assert.equal(h.fitCalls.length,1);assert.deepEqual(h.fitCalls[0],e);
 if(h.layerWrites.length){const w=h.layerWrites[0],i=h.layers.indexOf(h.selected);assert.deepEqual(w.next,h.layers.map((l,j)=>j===i?e.fitted:l));assert.deepEqual(w.identity,h.layers.map((_l,j)=>j!==i));}
}
function proof(name,kind,input,h,prevent,e=null){
 const s=h.state;console.log('NUDGE_PROOF '+JSON.stringify({name,kind,input,prevent,selected:h.selected??null,layers:h.layers,fitSurfaces:{image:h.ctx.imageFitSurfaces,enabled:h.ctx.layerFitSurfaces,aspect:h.ctx.printAspect},fit:e,fitCalls:h.fitCalls,keys:h.keys,writeCount:h.layerWrites.length,writes:h.layerWrites,source:hash(h.draft),result:hash(s.current),priorPast:hash(h.initialPast),past:hash(s.past),pastCount:s.past.length,priorFuture:hash(h.initialFuture),future:hash(s.future),futureCount:s.future.length,pastCurrent:s.past.at(-1)===h.draft,stateWrites:s.stateWrites,dirty:s.dirty,message:s.message,generation:s.generation,notices:h.notices}));
}
const boundaries=[
 ['left',{},'ArrowLeft',false,{x:0}],
 ['right-shift',{},'ArrowRight',true,{x:1}],
 ['top',{},'ArrowUp',false,{y:0}],
 ['bottom-shift',{},'ArrowDown',true,{y:1}],
 ['rotated-left',{rotation:45},'ArrowLeft',false,{x:0}],
 ['multi-image-left',{multi:true},'ArrowLeft',false,{x:0}],
 ['multi-text-top',{multi:true,text:true},'ArrowUp',false,{y:0}],
 ['legacy-front-left',{legacy:'front'},'ArrowLeft',false,{x:0}],
 ['legacy-back-bottom',{legacy:'back'},'ArrowDown',true,{y:1}],
];
for(const [name,opts,key,shift,edge] of boundaries)test('boundary '+name+' does not write fitted no-op',()=>{
 const h=harness(name,{...opts,...edge}),e=expected(h,key,shift);assert.deepEqual(e.fitted,h.selected,'independent precondition exact full fitted layer equals source');
 assert.notDeepEqual(e.requested,h.selected,'requested offset is nonzero');
 const p=h.key(key,{shiftKey:shift});assert.equal(p,1);verifyFit(h,e);assert.deepEqual(h.keys,[]);checks(h,h.layerWrites.length);
 proof(name,'target',{key,shift},h,p,e);
 assert.equal(h.layerWrites.length,0,'fitted no-op must not write layers');
});
test('partial, inward, middle, rotated, multi-size and legacy moves preserve exact accepted fit',()=>{
 for(const [name,opts,key,shift] of [
  ['partial-left',{x:.053},'ArrowLeft',false],['partial-right-shift',{x:.74},'ArrowRight',true],
  ['inward-left',{x:0},'ArrowRight',false],['middle-down',{},'ArrowDown',false],
  ['rotated-inward',{rotation:45,x:0},'ArrowRight',true],['multi-image-inward',{multi:true,x:0},'ArrowRight',false],
  ['multi-text-inward',{multi:true,text:true,y:0},'ArrowDown',false],
  ['legacy-front-inward',{legacy:'front',x:0},'ArrowRight',false],['legacy-back-inward',{legacy:'back',y:1},'ArrowUp',true],
  ['legacy-width-normalize',{legacy:'front',x:0,width:.20003,unrounded:true},'ArrowLeft',false],
 ]){
  const h=harness(name,opts),e=expected(h,key,shift);assert.notDeepEqual(geo(e.fitted),geo(h.selected));
  if(name==='partial-left')assert.ok(e.fitted.x>e.requested.x&&e.fitted.x<h.selected.x);
  if(name==='partial-right-shift')assert.ok(e.fitted.x<e.requested.x&&e.fitted.x>h.selected.x);
  if(name==='legacy-width-normalize'){assert.equal(e.fitted.x,h.selected.x);assert.notEqual(e.fitted.width,h.selected.width);}
  const p=h.key(key,{shiftKey:shift});assert.equal(p,1);verifyFit(h,e);checks(h,1);assert.deepEqual(h.keys,[]);proof(name,'move',{key,shift},h,p,e);
 }
});
test('keyboard ownership and other key routes unchanged',()=>{
 for(const [name,opts,key,extra,prevent,keys] of [
  ['input',{},'ArrowLeft',{target:{tagName:'INPUT'}},0,[]],['textarea',{},'ArrowLeft',{target:{tagName:'TEXTAREA'}},0,[]],
  ['select',{},'ArrowLeft',{target:{tagName:'SELECT'}},0,[]],['editable',{},'ArrowLeft',{target:{tagName:'DIV',isContentEditable:true}},0,[]],
  ['locked',{locked:true},'ArrowLeft',{},0,[]],['no-selection',{noSelected:true},'ArrowRight',{},0,[]],
  ['empty-legacy',{legacy:'front',noLayers:true},'ArrowUp',{},0,[]],['dialog',{confirmBack:true},'ArrowLeft',{},0,[]],
  ['other-tab',{tab:'variants'},'ArrowRight',{},0,[]],['other-key',{},'Tab',{},0,[]],
  ['delete',{},'Delete',{},1,[['remove','image']]],['undo',{},'z',{ctrlKey:true},1,[['undo']]],['redo',{},'Z',{metaKey:true,shiftKey:true},1,[['redo']]],
 ]){
 const h=harness(name,opts),p=h.key(key,extra);assert.equal(p,prevent);assert.deepEqual(h.keys,keys);assert.deepEqual(h.fitCalls,[]);checks(h,0);proof(name,'key-control',{key,extra},h,p);
 }
});
test('generic patch default history and explicit no-history remain unaffected even for identical placement',()=>{
 for(const history of [true,false]){
  const name='generic-'+history,h=harness(name),patch={x:h.selected.x,y:h.selected.y};
  const e={requested:{...h.selected,...patch},fitted:h.ctx.fit({...h.selected,...patch},h.ctx.printAspect)};assert.deepEqual(e.fitted,h.selected);
  if(history)h.patchLayer(h.selected.id,patch);else h.patchLayer(h.selected.id,patch,false);verifyFit(h,e);checks(h,1,history);proof(name,'generic',{patch,history},h,0,e);
 }
});
