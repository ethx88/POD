import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {createProductType,createCatalogProduct,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarPageOrder,calendarDates,createCalendarLayers,normalizeCalendarYear,updateCalendarYear} from '../shared/calendar.mjs';
import {resolvePrintSurface,layersForColor,layerDrawsInk} from '../shared/print-layout.mjs';

const fields=ts.createSourceFile('fields.tsx',readFileSync(new URL('../src/components/fields.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const editor=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function one(src,pred,label){const out=[];function visit(n){if(pred(n))out.push(n);ts.forEachChild(n,visit)}visit(src);assert.equal(out.length,1,label);return out[0];}
const decl=(src,name)=>one(src,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name);
function code(text){const result=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React},reportDiagnostics:true});assert.deepEqual(result.diagnostics.filter(x=>x.category===ts.DiagnosticCategory.Error),[]);return result.outputText;}
function evalCode(text,result,bindings={}){return Function(...Object.keys(bindings),code(text)+'\nreturn '+result)(...Object.values(bindings));}
const actual=(src,name,bindings={})=>evalCode(decl(src,name).getText(src).replace(/^export\s+/,''),name,bindings);
const React={createElement(type,props,...children){return {type,props:{...(props??{}),children}}}};
const Marker=function NumberFieldMarker(){};
function actualProps(label,bindings){
 const node=one(editor,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(editor)==='NumberField'&&n.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText(editor)==='label'&&ts.isStringLiteral(a.initializer)&&a.initializer.text===label),label);
 const field=evalCode('const field='+node.getText(editor)+';','field',{React,NumberField:Marker,...bindings});
 assert.strictEqual(field.type,Marker);assert.equal(field.props.label,label);return field.props;
}
function descendants(n){return n&&typeof n==='object'&&'type'in n?[n,...(n.props.children??[]).flatMap(descendants)]:[];}
function fieldCommit(props,rawInput){
 let displayed,editing;const writes=[],effects=[];
 const NumberField=actual(fields,'NumberField',{React,useState(init){displayed=typeof init==='function'?init():init;return [displayed,v=>{displayed=v;writes.push(v)}];},useRef(value){editing={current:value};return editing;},useEffect(fn){effects.push(fn)}});
 const tree=NumberField(props),inputs=descendants(tree).filter(x=>x.type==='input');assert.equal(inputs.length,1);const input=inputs[0].props;
 assert.equal(input.type,'number');assert.equal(input.inputMode,'decimal');assert.equal(input.value,String(props.value));assert.equal(input.min,props.min);assert.equal(input.max,props.max);assert.equal(input.step,props.step??1);assert.equal(Boolean(input.disabled),Boolean(props.disabled));
 assert.equal(effects.length,1);effects[0]();assert.equal(displayed,String(props.value));writes.length=0;assert.equal(editing.current,false);
 input.onFocus();assert.equal(editing.current,true);
 input.onChange({target:{value:rawInput}});assert.equal(displayed,rawInput);assert.equal(editing.current,true);
 input.onBlur({target:{value:rawInput}});assert.equal(editing.current,false);assert.equal(writes.length,2);assert.equal(writes[0],rawInput);assert.equal(writes[1],displayed);
 return {raw:displayed,rawWrites:writes,field:{label:props.label,value:props.value,min:input.min??null,max:input.max??null,step:input.step,inputMode:input.inputMode,disabled:Boolean(input.disabled),integerOptIn:props.integerOnly===true}};
}
const feb='month-02',customTitle='THÁNG HAI · MÙA XUÂN',date='2026-12-30T00:00:00.000Z',photo='/assets/11111111-1111-4111-8111-111111111111';
const page=(c,id=feb)=>c.layouts.find(x=>x.surfaceId===id);
const by=(c,id)=>page(c).layers.find(x=>x.id===id);
const title=c=>by(c,'calendar-month-title').text;
const isDate=l=>/^calendar-date-(?:[1-9]|[12]\d|3[01])$/.test(l.id);
const system=l=>isDate(l)||/^calendar-(?:weekday-[0-6]|month-title|cover-title)$/.test(l.id);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const geometry=l=>['x','y','width','height','rotation'].map(k=>l[k]);
const styles=['font','weight','sizePt','color','align','tracking','visible','locked','autoContrast'];
const actualSurfaceSize=actual(editor,'surfaceExportSize');
const actualGetLayout=actual(editor,'getSurfaceLayout');
const realSync=actual(editor,'syncCatalogProduct',{resolvePrintSurface,getSurfaceLayout:actualGetLayout,surfaceExportSize:actualSurfaceSize});
const realBudget=actual(editor,'assertCalendarRasterBudget',{calendarPageOrder,resolvePrintSurface,surfaceExportSize:actualSurfaceSize});
const updateDecl=one(editor,n=>ts.isVariableDeclaration(n)&&n.name.getText(editor)==='updateCatalog','updateCatalog');
assert.ok(ts.isCallExpression(updateDecl.initializer)&&updateDecl.initializer.expression.getText(editor)==='useCallback');
const updateArrow=updateDecl.initializer.arguments[0].getText(editor);
function fixture(tag){
 const t=createProductType('calendar','qa-type-'+tag,'Lịch QA');t.calendarYear=2027;t.createdAt=date;t.updatedAt=date;
 const p=createCatalogProduct(t,{id:'qa-design-'+tag,title:'QA',imageUrl:photo,createdAt:date,tags:[]},{id:'qa-product-'+tag,colorIds:['white'],sizeIds:[t.sizes[0].id]});
 p.createdAt=date;p.title='Lịch QA';p.catalog.selectedSurfaceId=feb;
 const l=page(p.catalog),heading=by(p.catalog,'calendar-month-title');Object.assign(heading,{text:customTitle,locked:false,font:'Lora',weight:700,sizePt:25,color:'#123456',autoContrast:false,tracking:2,align:'right',x:heading.x+.001});
 const picture=by(p.catalog,'calendar-photo');picture.x+=.002;picture.locked=true;
 for(const v of l.layers.filter(isDate))v.visible=false;
 const d=by(p.catalog,'calendar-date-1');Object.assign(d,{font:'Lora',weight:700,color:'#bb1133',autoContrast:false,locked:false,x:d.x+.001});
 const middle={...d,id:'calendar-date-user',name:'Giữ giữa',text:'Giữ nguyên',visible:true,locked:false,x:.15,y:.1,width:.3,height:.06,rotation:0};
 const upper={...middle,id:'user-upper',name:'Giữ trên',text:'Nội dung gốc',x:.35,y:.2,visible:false};
 l.layers.splice(l.layers.findIndex(isDate)+4,0,middle);l.layers.push(upper);
 validateCatalogProduct(p);return p;
}
function verifyGenerated(p,c,year){
 assert.equal(c.typeSnapshot.calendarYear,year);assert.equal(c.selectedSurfaceId,feb);
 assert.deepEqual({...c,typeSnapshot:p.catalog.typeSnapshot,layouts:p.catalog.layouts},p.catalog);
 assert.deepEqual({...c.typeSnapshot,calendarYear:2027},p.catalog.typeSnapshot);
 assert.deepEqual(c.layouts.map(l=>l.surfaceId),p.catalog.layouts.map(l=>l.surfaceId));assert.equal(c.layouts.length,13);
 const leap=year%4===0&&(year%100!==0||year%400===0);
 const md=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 for(const prior of p.catalog.layouts){
  const next=page(c,prior.surfaceId),surface=c.typeSnapshot.surfaces.find(s=>s.id===prior.surfaceId);
  assert.deepEqual({...next,layers:prior.layers},prior);
  const known=createCalendarLayers(surface,year,prior.artworkUrl,prior.designId),d=next.layers.filter(isDate);
  assert.equal(d.length,surface.pageRole==='month'?md[surface.month-1]:0);
  if(surface.pageRole==='month')assert.deepEqual(d.map(x=>x.id),Array.from({length:md[surface.month-1]},(_,i)=>'calendar-date-'+(i+1)));
  for(const old of prior.layers){
   const n=next.layers.find(x=>x.id===old.id);
   if(!system(old)){assert.strictEqual(n,old);assert.deepEqual(n,old);continue;}
   const fresh=known.find(x=>x.id===old.id);if(!fresh){assert.equal(n,undefined);continue;}
   for(const k of styles)assert.equal(n[k],old[k],old.id+' '+k);
   assert.deepEqual(geometry(n),!isDate(old)||year===2027?geometry(old):geometry(fresh));assert.equal(n.text,fresh.text);
  }
  assert.deepEqual(next.layers.filter(x=>!system(x)).map(x=>x.id),prior.layers.filter(x=>!system(x)).map(x=>x.id));
  if(prior.surfaceId===feb&&leap){const n=by(c,'calendar-date-29');assert.equal(n.visible,false,'#22 new leap day remains hidden');assert.equal(n.locked,true);assert.equal(n.text,'29');assert.equal(next.layers.at(-2).id,n.id);}
 }
 assert.equal(title(c),'THÁNG 2 · '+year);assert.notEqual(title(c),customTitle);
 validateCatalogProduct({...p,catalog:c});
}

function yearHarness(tag,rawInput){
 const p=fixture(tag),before=structuredClone(p),serialized=JSON.stringify(p),events=[],written=[],notify=[];
 const sync=(draft,c)=>{events.push(['sync',c.typeSnapshot.calendarYear]);return realSync(draft,c)};
 const budget=c=>{events.push(['budget',c.typeSnapshot.calendarYear]);return realBudget(c)};
 const generate=(c,year,art,design)=>{events.push(['generate',year]);return updateCalendarYear(c,year,art,design)};
 const onNotify=(...args)=>notify.push(args);
 const update=evalCode('const run='+updateArrow+';','run',{draft:p,syncCatalogProduct:sync,assertCalendarRasterBudget:budget,applyDraft:(next,history)=>{events.push(['applyDraft',history]);written.push({product:next,history})},onNotify});
 const handler=actual(editor,'changeCalendarYear',{catalog:p.catalog,draft:p,syncCatalogProduct:sync,assertCalendarRasterBudget:budget,updateCalendarYear:generate,updateCatalog:c=>{events.push(['updateCatalog',c.typeSnapshot.calendarYear]);return update(c)},onNotify});
 const props=actualProps('Năm lịch',{catalog:p.catalog,normalizeCalendarYear,busy:false,changeCalendarYear:y=>{events.push(['callback',y]);return handler(y)}});
 assert.equal(props.value,2027);assert.equal(props.min,1900);assert.equal(props.max,9999);assert.equal(props.disabled,false);
 const result=fieldCommit(props,rawInput);
 assert.deepEqual(notify,[]);assert.deepEqual(p,before);assert.equal(JSON.stringify(p),serialized,'source remains immutable');
 return {p,events,written,notify,...result};
}
function assertNoWrite(h){assert.deepEqual(h.events,[]);assert.deepEqual(h.written,[]);assert.equal(title(h.p.catalog),customTitle);}
function assertAccepted(h,value,year,raw){
 assert.equal(h.raw,raw);
 assert.deepEqual(h.events,[['callback',value],['sync',2027],['budget',2027],['generate',value],['updateCatalog',year],['sync',year],['budget',year],['applyDraft',true]]);
 assert.equal(h.written.length,1);const next=h.written[0];assert.equal(next.history,true);
 verifyGenerated(h.p,next.product.catalog,year);
 const expected=realSync(h.p,updateCalendarYear(h.p.catalog,value,h.p.artworkUrl,h.p.designId));assert.deepEqual(next.product,expected,'actual source updateCatalog boundary exact full draft');
 validateCatalogProduct(next.product);
}
function yearProof(name,input,h){
 const r=h.written[0]?.product??h.p,c=r.catalog,day29=by(c,'calendar-date-29')??null;const active=layersForColor(page(c),c.selectedColorId,r.color).filter(layerDrawsInk).map(x=>x.id);
 console.log('YEAR_PROOF '+JSON.stringify({name,kind:'year',input,field:h.field,raw:h.raw,rawWrites:h.rawWrites,events:h.events,writeCount:h.written.length,history:h.written[0]?.history??null,source:hash(h.p),result:hash(r),sourceTitle:title(h.p.catalog),resultYear:c.typeSnapshot.calendarYear,resultTitle:title(c),otherPages:hash(c.layouts.filter(x=>x.surfaceId!==feb)),day29,active,order:page(c).layers.map(x=>x.id)}));
}
for(const [name,input,value,year,raw] of [
 ['same-fraction','2027.5',2027.5,2027,'2027.5'],
 ['next-fraction','2028.5',2028.5,2028,'2028.5'],
 ['below-fraction','1899.5',1900,1900,'1900'],
 ['above-fraction','9999.5',9999,9999,'9999'],
]){
 test('calendar year rejects '+input+' at field commit before any model write',()=>{
  const h=yearHarness(name,input);
  // Baseline's real accepted path is proved before the desired guard assertions.
  if(h.events.length)assertAccepted(h,value,year,raw);else assertNoWrite(h);
  yearProof(name,input,h);
  assert.equal(h.raw,'2027','fraction must restore current raw year');
  assert.deepEqual(h.events,[],'fraction must never call year handler or write boundary');assert.equal(h.written.length,0);
 });
}
test('integer year values including integer-valued decimals retain old commit semantics',()=>{
 const cases=[['2027',null,2027],['2027.0',null,2027],['2028',2028,2028],['2028.0',2028,2028],['1900',1900,1900],['9999',9999,9999]];
 for(const [i,[input,value,year]] of cases.entries()){
  const name='integer-'+i,h=yearHarness(name,input);if(value===null){assert.equal(h.raw,'2027');assertNoWrite(h);}else assertAccepted(h,value,year,String(year));
  yearProof(name,input,h);
 }
});
test('integer years outside the allowed range still clamp at both boundaries',()=>{
 for(const [i,[input,y]] of [['1899',1900],['0',1900],['10000',9999]].entries()){
  const name='clamp-'+i,h=yearHarness(name,input);assertAccepted(h,y,y,String(y));yearProof(name,input,h);
 }
});
test('blank and nonfinite year strings keep current value and make no callback',()=>{
 for(const [i,input] of ['','   ','NaN','Infinity','-Infinity','1e309','abc'].entries()){
  const name='invalid-'+i,h=yearHarness(name,input);assert.equal(h.raw,'2027');assertNoWrite(h);yearProof(name,input,h);
 }
});
test('actual non-year price, geometry and ordinary step-one text size accept fractional values',()=>{
 const p=fixture('decimal-controls'),before=structuredClone(p),cases=[];
 const priceCalls=[];const price=actualProps('Giá',{draft:p,onChange:x=>priceCalls.push(x)});const h1=fieldCommit(price,'29.75');
 assert.equal(h1.raw,'29.75');assert.deepEqual(priceCalls,[{...p,price:29.75}]);cases.push(['price','29.75',h1,priceCalls]);
 const overlay=by(p.catalog,'calendar-date-user'),geometryCalls=[],round1=actual(editor,'round1');
 const x=actualProps('X (%)',{layer:overlay,round1,onPatch:x=>geometryCalls.push(x)});const h2=fieldCommit(x,'12.5');
 assert.equal(h2.raw,'12.5');assert.deepEqual(geometryCalls,[{x:.125}]);cases.push(['geometry','12.5',h2,geometryCalls]);
 const heading=by(p.catalog,'calendar-month-title'),textCalls=[];const size=actualProps('Cỡ chữ (pt in)',{layer:heading,onPatch:x=>textCalls.push(x)});const h3=fieldCommit(size,'23.5');
 assert.equal(h3.field.step,1);assert.equal(h3.raw,'23.5');assert.deepEqual(textCalls,[{sizePt:23.5}]);cases.push(['text-size','23.5',h3,textCalls]);assert.deepEqual(p,before);
 for(const [name,input,h,calls] of cases)console.log('YEAR_PROOF '+JSON.stringify({name,kind:'other',input,field:h.field,raw:h.raw,rawWrites:h.rawWrites,callbacks:calls.length,callbackHash:hash(calls),source:hash(p)}));
});
test('explicit shared same-year regeneration remains distinct from field no-op and retains leap behavior',()=>{
 const p=fixture('explicit-shared'),before=structuredClone(p);
 for(const year of [2027,2028]){
  const c=updateCalendarYear(p.catalog,year,p.artworkUrl,p.designId);verifyGenerated(p,c,year);assert.deepEqual(p,before);
  console.log('YEAR_PROOF '+JSON.stringify({name:'shared-'+year,kind:'shared',source:hash(p),result:hash(c),resultYear:year,resultTitle:title(c),day29:by(c,'calendar-date-29')??null,otherPages:hash(c.layouts.filter(x=>x.surfaceId!==feb))}));
 }
});
