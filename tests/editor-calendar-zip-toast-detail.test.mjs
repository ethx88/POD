import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType,createCatalogProduct,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarPageOrder,normalizeCalendarYear} from '../shared/calendar.mjs';
import {layerDrawsInk,layersForColor,layersFromLayout,resolvePrintSurface} from '../shared/print-layout.mjs';
import {createZip} from '../src/lib/zip-archive.ts';
const text=readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),appText=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('ProductEditor.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),app=ts.createSourceFile('App.tsx',appText,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function extract(tree,predicate){const matches=[];function walk(n){if(predicate(n))matches.push(n);ts.forEachChild(n,walk)}walk(tree);assert.equal(matches.length,1);return matches[0]}
function fn(name,bindings={}){
 const node=extract(ast,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name),compiled=ts.transpileModule(node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function(...Object.keys(bindings),compiled+'\nreturn '+name)(...Object.values(bindings));
}
function exportCallback(downloadBlob,notify){
 const node=extract(app,n=>ts.isJsxAttribute(n)&&n.name.getText(app)==='onExport');
 assert.ok(ts.isJsxExpression(node.initializer)&&ts.isArrowFunction(node.initializer.expression));
 const compiled=ts.transpileModule('const f='+node.initializer.expression.getText(app),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function('downloadBlob','notify',compiled+'\nreturn f')(downloadBlob,notify);
}
const surfaceExportSize=fn('surfaceExportSize'),assertCalendarRasterBudget=fn('assertCalendarRasterBudget',{calendarPageOrder,resolvePrintSurface,surfaceExportSize}),getSurfaceLayout=fn('getSurfaceLayout'),safeFileName=fn('safeFileName');
const generic='Đã xuất bộ artwork ZIP',pngNotice='Đã xuất PNG artwork',persistent='Đã xuất đủ 13 trang PNG và manifest trong ZIP.',detail=names=>names.length?'Trang không có lớp ảnh/chữ có nội dung đang bật: '+names.join(', ')+'.':undefined;
const months=['Bìa',...Array.from({length:12},(_,i)=>'Tháng '+(i+1))],source='/assets/11111111-1111-4111-8111-111111111111';
function fixture(kind){
 const type=createProductType('calendar','toast-calendar');type.calendarYear=2027;type.surfaces.forEach(p=>p.dpi=96);
 const p=createCatalogProduct(type,{id:'design',title:'QA',imageUrl:source},{id:'toast-product',colorIds:['white'],sizeIds:[type.sizes[0].id]});p.title='QA Lịch Tết';
 const hide=l=>l.layers.forEach(x=>x.visible=false),may=p.catalog.layouts[5];
 if(kind==='hidden')hide(may);
 if(kind==='override'){hide(may);may.layers.find(x=>x.type==='image').visible=true;may.colorArtworks={white:''};}
 if(kind==='all')p.catalog.layouts.forEach(hide);
 validateCatalogProduct(p);return p;
}
async function actualHandlerAndApp(kind,names,fail){
 const p=fixture(kind),original=structuredClone(p),catalog=p.catalog,events=[],args=[],messages=[],busy=[],fonts=[],compose=[];
 const notify=(...a)=>events.push(['notify',...a]);
 const callback=exportCallback((blob,name)=>{events.push(['download',blob,name]);if(fail==='download')throw Error('download-fault')},notify);
 const run=fn('handleCalendarExport',{catalog,draft:p,selectedColor:catalog.typeSnapshot.colors.find(x=>x.id==='white'),assertCalendarRasterBudget,getSurfaceLayout,layersFromLayout,layersForColor,layerDrawsInk,requireExportFonts:async(l)=>{fonts.push(l);if(fail==='font'&&fonts.length===3)throw Error('font-fault')},composeBlob:async(l,o)=>{compose.push(o);return new Blob(['page-'+compose.length])},normalizeCalendarYear,createZip,safeFileName,onExport:(...a)=>{args.push(a);return callback(...a)},setBusy:v=>busy.push(v),setMessage:v=>messages.push(v),onNotify:notify});
 await run();assert.deepEqual(p,original);assert.deepEqual(busy,[true,false]);assert.equal(messages[0],'Đang tạo bộ lịch 13 trang…');
 if(fail==='font'){assert.deepEqual(events,[['notify','font-fault',{error:true}]]);assert.equal(args.length,0);assert.equal(fonts.length,3);assert.equal(compose.length,2);assert.equal(messages.at(-1),'');return;}
 assert.equal(fonts.length,13);assert.equal(compose.length,13);assert.equal(args.length,1);assert.equal(events.length,2);
 assert.equal(events[0][0],'download');assert.strictEqual(events[0][1],args[0][0]);assert.equal(events[0][2],args[0][1]);assert.equal(args[0][1],'qa-lich-tet-2027.zip');assert.equal(args[0][0].type,'application/zip');assert.equal(events[1][0],'notify');
 if(fail==='download'){assert.deepEqual(events[1],['notify','download-fault',{error:true}]);assert.equal(messages.at(-1),'');return;}
 const d=detail(names),expected=d?generic+'. '+d:generic;
 // Exact observed toast content is the primary old expected-red discriminator before optional arity.
 assert.equal(events[1][1],expected);
 assert.deepEqual(events[1],['notify',expected]);assert.equal(args[0].length,d?3:2);if(d)assert.equal(args[0][2],d);
 assert.equal(messages.at(-1),d?persistent+' '+d:persistent);
}
test('calendar ZIP full keeps generic toast and exact two-argument callback',async()=>actualHandlerAndApp('full',[]));
test('calendar ZIP hidden May exposes same detail in one App toast',async()=>actualHandlerAndApp('hidden',['Tháng 5']));
test('calendar ZIP selected-color empty May exposes same detail in one App toast',async()=>actualHandlerAndApp('override',['Tháng 5']));
test('calendar ZIP all thirteen names expose longest canonical one App toast',async()=>actualHandlerAndApp('all',months));
test('actual App export callback keeps generic PNG and ZIP behavior without detail',()=>{
 const blob=new Blob(['fixture']);const cases=[['file.zip',undefined,generic],['file.png',undefined,pngNotice],['file.png',detail(['Tháng 5']),pngNotice]];
 for(const [name,d,expected] of cases){const events=[],run=exportCallback((...a)=>events.push(['download',...a]),(...a)=>events.push(['notify',...a]));if(d===undefined)run(blob,name);else run(blob,name,d);assert.deepEqual(events,[['download',blob,name],['notify',expected]]);}
});
test('calendar ZIP font or actual App download failure never sends completion toast',async()=>{
 await actualHandlerAndApp('hidden',['Tháng 5'],'font');await actualHandlerAndApp('hidden',['Tháng 5'],'download');
});
