import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,validateProductType} from '../shared/catalog.mjs';
import {defaultPrintZone,fitLayerToSurfaces,resolveSurfaceZone} from '../shared/print-layout.mjs';
import {createCalendarLayers} from '../shared/calendar.mjs';
import {PRODUCT_SURFACES} from '../src/lib/product-surfaces.mjs';
const source=ts.createSourceFile('ProductTypes.tsx',readFileSync(new URL('../src/pages/ProductTypes.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const plain=x=>JSON.parse(JSON.stringify(x)),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function decl(name){const a=source.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert.equal(a.length,1,name);return a[0];}
function variable(root,name){const a=(ts.isSourceFile(root)?root.statements:root.body.statements).filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations]).filter(n=>n.name.getText(source)===name);assert.equal(a.length,1,name);return a[0];}
function evalCode(code,result,bindings={}){const c=ts.transpileModule(code+'\nreturn '+result+';', {compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},reportDiagnostics:true});assert.deepEqual(c.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),c.outputText)(...Object.values(bindings));}
const detail=decl('ProductTypeDetail'),updateInit=variable(detail,'update').initializer;assert.ok(ts.isCallExpression(updateInit)&&updateInit.expression.getText(source)==='useCallback');
const constants=Object.fromEntries(['MIN_ZONE','HANDLES','HANDLE_CURSOR','SAMPLE_PLACEMENT','SAMPLE_ARTWORK','STRAP_SAMPLE'].map(n=>[n,evalCode('const v='+variable(source,n).initializer.getText(source)+';','v')]));
const renderNames=['surfaceView','surfaceZone','typePreviewCatalog','SurfacesTab','applyZoneDrag','snapZone','ZoneStage'];
const components=new Set();for(const n of ['SurfacesTab','ZoneStage']){function visit(x){if((ts.isJsxOpeningElement(x)||ts.isJsxSelfClosingElement(x))&&/^[A-Z]\w*$/.test(x.tagName.getText(source)))components.add(x.tagName.getText(source));ts.forEachChild(x,visit)}visit(decl(n));}
const JSX={createElement(type,props,...children){return {type:typeof type==='function'?type.name:type,props:{...props,children}};}};
function elements(tree,pred){if(!tree||typeof tree!=='object')return [];if(Array.isArray(tree))return tree.flatMap(n=>elements(n,pred));return [...(pred(tree)?[tree]:[]),...elements(tree.props?.children,pred)];}
function one(tree,pred,name){const rows=elements(tree,pred);assert.equal(rows.length,1,name);return rows[0];}
const stamp='2027-01-02T00:00:00.000Z',badMessage='Invalid surface zone: use an ordered normalized rectangle with minimum width and height 0.02';
const guidance='Vùng in hình chữ nhật cần nằm trong ảnh mẫu và mỗi chiều ít nhất 2%. Hãy nới chiều hẹp hoặc kéo vào trong ảnh.';
function quadFor([x0,y0,x1,y1],reverse=false){const w=x1-x0,h=y1-y0,q=[{x:x0,y:y0},{x:x1,y:y0+h*.025},{x:x1-w*.08,y:y1},{x:x0+w*.06,y:y1-h*.025}];return reverse?q.reverse():q;}
function fixture(c){const t=createProductType('tshirt','qa-'+c.name,'QA calibration '+c.name);t.createdAt=stamp;t.updatedAt=stamp;t.revision=7;t.status='ready';const front=t.surfaces[0],back=t.surfaces[1];assert.equal(front.id,'front');assert.equal(back.id,'back');
 if(c.rect){front.zone=c.zone.slice();delete front.quad;}else{delete front.zone;front.quad=quadFor(c.zone,!!c.reverse);}
 back.zone=[.23,.29,.67,.76];back.name='QA other panel';t.sizes[0].surfaceOverrides={front:{widthMm:310,heightMm:410},back:{widthMm:330,heightMm:420}};
 assert.strictEqual(validateProductType(t),t);assert.deepEqual(resolveSurfaceZone(front,'tshirt','front'),c.zone);return t;}
function validation(t){try{assert.strictEqual(validateProductType(t),t);return {ok:true};}catch(e){return {ok:false,message:e.message,status:e.status??null};}}
function css([x0,y0,x1,y1]){return {left:`${x0*100}%`,top:`${y0*100}%`,width:`${(x1-x0)*100}%`,height:`${(y1-y0)*100}%`};}
const keys=['left','top','width','height'];
function harness(c){const original=fixture(c),initial=plain(original),generationRef={current:7};let draft=original,dirty=false,selected='front',cursor=0,seq=0,currentTree,frameProps,currentZone;
 const refs=[],pending=new Map(),setters=[],changes=[],notices=[],captures=[],releases=[],rafTrace=[],frameWrites=[],guideWrites=[],dispatches=[],reconciliations=[],models=new Map();
 const setDraft=recipe=>{draft=recipe(draft);setters.push(['draft',hash(draft)]);},setDirty=v=>{dirty=v;setters.push(['dirty',v]);};
 const update=evalCode('const update='+updateInit.arguments[0].getText(source)+';','update',{generationRef,setDraft,setDirty});
 const notify=(...x)=>notices.push(plain(x));
 const spyStyle=(tag,obj,trace)=>new Proxy(obj,{set(o,k,v){trace.push([tag,k,v]);o[k]=v;return true;}});
 const frameRaw={},guideXRaw={},guideYRaw={};const pointerNode=label=>({label,setPointerCapture(id){captures.push([label,id]);},releasePointerCapture(id){releases.push([label,id]);}});
 const stageNode={getBoundingClientRect(){return {left:100,top:200,width:500,height:400}}},frameNode={...pointerNode('frame'),style:spyStyle('frame',frameRaw,frameWrites)},gx={style:spyStyle('x',guideXRaw,guideWrites)},gy={style:spyStyle('y',guideYRaw,guideWrites)},handleNode=pointerNode(c.handle);
 const requestAnimationFrame=fn=>{const id=++seq;pending.set(id,fn);rafTrace.push(['request',id]);return id;};const cancelAnimationFrame=id=>{rafTrace.push(['cancel',id]);pending.delete(id);};
 const bindings={...constants,...Object.fromEntries([...components].map(n=>[n,n])),React:JSX,PRODUCT_SURFACES,resolveSurfaceZone,defaultPrintZone,fitLayerToSurfaces,createProductType,createCalendarLayers,useState:i=>[i,()=>{}],useMemo:fn=>fn(),useCallback:fn=>fn,useRef:i=>{const n=cursor++;return refs[n]??(refs[n]={current:i});},useEffect:()=>{},useDisplaySettings:()=>({snapPx:8}),requestAnimationFrame,cancelAnimationFrame,uid:()=>{assert.fail('unexpected add surface');}};
 const render=evalCode(renderNames.map(n=>decl(n).getText(source)).join('\n'),'{SurfacesTab,ZoneStage}',bindings);
 function mount(reconcile=false){const tree=render.SurfacesTab({draft,update,notify,selectedId:selected,setSelectedId:v=>{selected=v;setters.push(['selected',v]);},previewColor:'#123456'});const z=one(tree,n=>n.type==='ZoneStage','actual SurfacesTab ZoneStage');currentZone=z.props.zone;const push=z.props.onChange;assert.equal(typeof push,'function');cursor=0;
  currentTree=render.ZoneStage({...z.props,onChange:next=>{changes.push(plain(next));push(next);}});assert.equal(refs.length,6);const stage=one(currentTree,n=>n.props?.className==='pt-zone-stage','stage');const frame=one(currentTree,n=>n.props?.className==='pt-zone-frame','frame');frameProps=frame.props;const x=one(currentTree,n=>n.props?.className==='pt-zone-guide vertical','x guide'),y=one(currentTree,n=>n.props?.className==='pt-zone-guide horizontal','y guide');
  assert.strictEqual(stage.props.ref,refs[0]);assert.strictEqual(frame.props.ref,refs[1]);assert.strictEqual(x.props.ref,refs[2]);assert.strictEqual(y.props.ref,refs[3]);stage.props.ref.current=stageNode;frame.props.ref.current=frameNode;x.props.ref.current=gx;y.props.ref.current=gy;
  if(reconcile){Object.assign(frameRaw,frameProps.style);reconciliations.push(plain(frameProps.style));}else{Object.assign(frameRaw,frameProps.style);guideXRaw.opacity='0';guideYRaw.opacity='0';}
  assert.deepEqual(frameProps.style,css(currentZone));if('notify' in z.props)assert.strictEqual(z.props.notify,notify);
 }
 mount();
 function target(){return c.handle==='move'?frameProps:one(currentTree,n=>n.props?.className===`pt-zone-handle ${c.handle}`,'actual grip').props;}
 function dispatch(prop,dx=0,dy=0,alt=c.alt!==false,bubble=false){const who=c.handle==='move'?'frame':c.handle,p=target(),record={prop,dx,dy,alt,who,pointerId:7,prevent:0,stop:0};dispatches.push(record);const event={pointerId:7,clientX:200+500*dx,clientY:250+400*dy,altKey:alt,currentTarget:who==='frame'?frameNode:handleNode,preventDefault(){record.prevent++;},stopPropagation(){record.stop++;}};p[prop](event);
  if(bubble&&who!=='frame'){const parent={prop,dx,dy,alt,who:'frame-bubble',pointerId:7,prevent:0,stop:0};dispatches.push(parent);event.currentTarget=frameNode;frameProps[prop](event);}
 }
 function flush(){const id=refs[4].current;assert.ok(id&&pending.has(id));const fn=pending.get(id);pending.delete(id);rafTrace.push(['paint',id]);fn();}
 function propRerender(){const current=structuredClone(draft);current.revision=8;current.surfaces[0].quad=quadFor(c.replacement);delete current.surfaces[0].zone;assert.strictEqual(validateProductType(current),current);draft=current;mount(true);assert.deepEqual(currentZone,c.replacement);}
 function snapshot(){const model=plain(draft),draftHash=hash(draft);models.set(draftHash,model);return plain({draftHash,validation:validation(draft),status:draft.status,revision:draft.revision,selected,dirty,generation:generationRef.current,zone:currentZone,active:refs[5].current,raf:refs[4].current,pending:[...pending.keys()],frame:{...frameRaw},guides:[guideXRaw.opacity,guideYRaw.opacity],setters,changes,notices,captures,releases,rafTrace,frameWrites,guideWrites,reconciliations});}
 return {dispatch,flush,propRerender,snapshot,get draft(){return draft;},get models(){return [...models];},get original(){return original;},get initial(){return initial;},get dispatches(){return dispatches;}};
}
const V=[.4,.2,.415,.8],H=[.2,.4,.8,.415],R=[.3,.2,.6,.7];
const cases=[
 {name:'thin-width-move-pending',zone:V,handle:'move',dx:.07,dy:.05,rounded:[.47,.25,.485,.85],bad:true},
 {name:'thin-width-snap-painted',zone:V,handle:'move',dx:.0925,dy:0,alt:false,paint:true,guide:[true,true],rounded:[.4925,.2,.5075,.8],bad:true},
 {name:'thin-width-orthogonal-n',zone:V,handle:'n',dx:0,dy:-.05,paint:true,rounded:[.4,.15,.415,.8],bad:true},
 {name:'thin-height-move-painted',zone:H,handle:'move',dx:.05,dy:.07,paint:true,rounded:[.25,.47,.85,.485],bad:true},
 {name:'thin-height-orthogonal-e',zone:H,handle:'e',dx:.08,dy:0,rounded:[.2,.4,.88,.415],bad:true},
 {name:'quad-edge-west',zone:[.01,.2,.025,.8],handle:'w',dx:.002,dy:0,rounded:[-.025,.2,.025,.8],bad:true},
 {name:'quad-edge-east-reversed',zone:[.97,.2,.985,.8],reverse:true,handle:'e',dx:-.002,dy:0,paint:true,rounded:[.97,.2,1.02,.8],bad:true},
 {name:'quad-edge-north',zone:[.2,.01,.8,.025],handle:'n',dx:0,dy:.002,rounded:[.2,-.025,.8,.025],bad:true},
 {name:'quad-edge-south-reversed',zone:[.2,.97,.8,.985],reverse:true,handle:'s',dx:0,dy:-.002,paint:true,rounded:[.2,.97,.8,1.02],bad:true},
 {name:'valid-small-rect-edge-west',rect:true,zone:[.01,.2,.035,.8],handle:'w',dx:.002,dy:0,paint:true,rounded:[-.015,.2,.035,.8],bad:true},
 {name:'valid-small-rect-edge-south',rect:true,zone:[.2,.96,.8,.985],handle:'s',dx:0,dy:-.002,rounded:[.2,.96,.8,1.01],bad:true},
 {name:'thin-width-invalid-cancel',zone:V,handle:'move',dx:.07,dy:.05,paint:true,cancel:true,rounded:[.47,.25,.485,.85],bad:true},
 {name:'current-prop-restore',zone:V,handle:'move',dx:.07,dy:.05,paint:true,replacement:[.25,.15,.265,.75],second:[.1,.04],rounded:[.5,.24,.515,.84],bad:true},
 {name:'deliberate-width-expansion',zone:V,handle:'e',dx:.08,dy:0,paint:true,rounded:[.4,.2,.495,.8]},
 {name:'deliberate-height-expansion',zone:H,handle:'s',dx:0,dy:.08,rounded:[.2,.4,.8,.495]},
 {name:'rounded-minimum-legal',zone:[.4,.2,.41999,.8],handle:'move',dx:.1,dy:.03,rounded:[.5,.23,.52,.83],rawThin:true},
 {name:'rect-normal-move',rect:true,zone:R,handle:'move',dx:.1,dy:.05,rounded:[.4,.25,.7,.75]},
 {name:'rect-normal-diagonal',rect:true,zone:R,handle:'nw',dx:-.1,dy:-.06,paint:true,rounded:[.2,.14,.6,.7]},
 {name:'rect-clamp',rect:true,zone:R,handle:'move',dx:1,dy:1,rounded:[.7,.5,1,1]},
 {name:'rect-snap',rect:true,zone:[.2,.3,.4,.5],handle:'move',dx:.2,dy:.1,alt:false,paint:true,guide:[true,true],rounded:[.4,.4,.6,.6]},
 {name:'quad-no-move',zone:V,handle:'move',noMove:true,rounded:null},
 {name:'quad-return-start',zone:[.25,.125,.265625,.875],handle:'move',dx:.05,dy:.03,paint:true,returnStart:true,rounded:null},
 {name:'rect-valid-cancel',rect:true,zone:R,handle:'move',dx:.1,dy:.05,paint:true,cancel:true,rounded:[.4,.25,.7,.75]},
 {name:'quad-edge-legal-expansion',zone:[.01,.2,.025,.8],handle:'e',dx:.06,dy:0,rounded:[.01,.2,.085,.8]},
 {name:'legal-small-rect-orthogonal',rect:true,zone:[.01,.2,.035,.8],handle:'n',dx:0,dy:-.05,paint:true,rounded:[.01,.15,.035,.8]},
];
function expectedRecord(current,zone){return {...current,status:'draft',surfaces:current.surfaces.map(x=>{if(x.id!=='front')return x;const next={...x,zone};delete next.quad;return next;})};}
for(const c of cases)test('zone drag '+c.name,()=>{const h=harness(c),steps={initial:h.snapshot()};h.dispatch('onPointerDown');steps.down=h.snapshot();assert.deepEqual(steps.down.captures,[[c.handle==='move'?'frame':c.handle,7]]);assert.equal(h.dispatches[0].prevent,1);assert.equal(h.dispatches[0].stop,1);assert.deepEqual(steps.down.active.start,c.zone);assert.equal(steps.down.generation,7);
 if(!c.noMove){h.dispatch('onPointerMove',c.dx,c.dy);steps.moved=h.snapshot();assert.ok(steps.moved.raf);assert.equal(steps.moved.draftHash,steps.initial.draftHash);assert.deepEqual([steps.moved.active.guideX,steps.moved.active.guideY],c.guide??[false,false]);if(c.paint){h.flush();steps.painted=h.snapshot();assert.deepEqual(steps.painted.frame,css(steps.painted.active.next));}}
 if(c.returnStart){h.dispatch('onPointerMove',0,0);h.flush();steps.returned=h.snapshot();assert.deepEqual(steps.returned.active.next,c.zone);}
 if(c.replacement){h.propRerender();steps.rerendered=h.snapshot();assert.deepEqual(steps.rerendered.active.start,c.zone);assert.deepEqual(steps.rerendered.zone,c.replacement);h.dispatch('onPointerMove',...c.second);h.flush();steps.afterRerenderPaint=h.snapshot();assert.notDeepEqual(steps.afterRerenderPaint.frame,css(c.replacement));}
 const before=h.snapshot(),record=plain(h.draft);steps.before=before;assert.deepEqual(before.validation,{ok:true});assert.equal(before.dirty,false);assert.equal(before.generation,7);assert.deepEqual(before.setters,[]);assert.deepEqual(before.changes,[]);assert.deepEqual(before.notices,[]);assert.ok(before.active);
 const rounded=before.active.next.map(v=>Math.round(v*1e4)/1e4),changed=before.active.next.some((v,i)=>v!==before.active.start[i]);
 if(c.rounded){assert.ok(changed);assert.deepEqual(rounded,c.rounded);if(c.rawThin)assert.ok(before.active.next[2]-before.active.next[0]<.02-1e-12);}else assert.equal(changed,false);
 const newModel=changed?expectedRecord(record,rounded):record,val=validation(newModel);if(c.bad)assert.deepEqual(val,{ok:false,message:badMessage,status:null});else assert.deepEqual(val,{ok:true});
 const common=plain(before);common.active=null;common.raf=0;common.pending=[];common.guides=['0','0'];common.guideWrites.push(['x','opacity','0'],['y','opacity','0']);common.releases.push([c.handle==='move'?'frame':c.handle,7]);if(before.raf)common.rafTrace.push(['cancel',before.raf]);
 const old=plain(common);if(changed){old.draftHash=hash(newModel);old.validation=val;old.status=newModel.status;old.dirty=true;old.generation++;old.changes.push(rounded);old.setters.push(['draft',old.draftHash],['dirty',true]);}
 const desired=plain(c.bad?common:old);if(c.bad){desired.frame=css(before.zone);for(const key of keys)desired.frameWrites.push(['frame',key,desired.frame[key]]);desired.notices.push([guidance,{error:true}]);}
 h.dispatch(c.cancel?'onPointerCancel':'onPointerUp',0,0,c.alt!==false,true);const actual=h.snapshot();assert.deepEqual(h.original,h.initial);assert.equal(h.dispatches.at(-1).prevent,0);assert.equal(h.dispatches.at(-1).stop,0);
 const expectedOldModel=newModel,expectedDesiredModel=c.bad?record:newModel;
 // Raw proof includes full original, current source and predicted concrete records, not only hashes/status.
 console.log('ZONE_PROOF '+JSON.stringify({name:c.name,bad:!!c.bad,case:c,steps,before,actual,old,desired,initialModel:h.initial,currentModel:record,expectedOldModel,expectedDesiredModel,actualModel:plain(h.draft),models:h.models,dispatches:h.dispatches}));
 assert.ok(JSON.stringify(actual)===JSON.stringify(old)||JSON.stringify(actual)===JSON.stringify(desired),'unexpected full release phase');
 assert.deepEqual(actual,desired,'only valid rounded rectangle may write; rejected drag restores current frame and notifies once');assert.deepEqual(h.draft,expectedDesiredModel);
});
