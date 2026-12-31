import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType,createCatalogProduct,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarPageOrder,normalizeCalendarYear} from '../shared/calendar.mjs';
import {layerDrawsInk,layersForColor,layersFromLayout,resolvePrintSurface} from '../shared/print-layout.mjs';
import {createZip} from '../src/lib/zip-archive.ts';
const source=readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'), ast=ts.createSourceFile('ProductEditor.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function fn(name,binding={}){
 const found=[];function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name)found.push(n);ts.forEachChild(n,walk)}walk(ast);assert.equal(found.length,1,name);
 const compiled=ts.transpileModule(found[0].getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function(...Object.keys(binding),compiled+'\nreturn '+name)(...Object.values(binding));
}
const surfaceExportSize=fn('surfaceExportSize'),assertCalendarRasterBudget=fn('assertCalendarRasterBudget',{calendarPageOrder,resolvePrintSurface,surfaceExportSize}),getSurfaceLayout=fn('getSurfaceLayout'),safeFileName=fn('safeFileName');
const generic='Đã xuất đủ 13 trang PNG và manifest trong ZIP.',note=(names)=>generic+' Trang không có lớp ảnh/chữ có nội dung đang bật: '+names.join(', ')+'.';
const names=['00-cover.png',...Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0')+'-month-'+String(i+1).padStart(2,'0')+'.png')];
const ids=['cover',...Array.from({length:12},(_,i)=>'month-'+String(i+1).padStart(2,'0'))];
const sourceUrl='/assets/11111111-1111-4111-8111-111111111111';
function fixture(variant){
 const type=createProductType('calendar','notice-calendar');type.calendarYear=2027;type.surfaces.forEach(p=>p.dpi=96);
 const p=createCatalogProduct(type,{id:'design',title:'QA',imageUrl:sourceUrl},{id:'notice-product',colorIds:['white'],sizeIds:[type.sizes[0].id]});p.title='QA Lịch Tết';
 const hide=(layout)=>layout.layers.forEach(l=>l.visible=false);
 const may=p.catalog.layouts[5];
 if(variant==='hidden')hide(may);
 if(variant==='override'){hide(may);may.layers.find(l=>l.type==='image').visible=true;may.colorArtworks={white:''};}
 if(variant==='multiple'){hide(p.catalog.layouts[0]);hide(may);const dec=p.catalog.layouts[12];hide(dec);const text=dec.layers.find(l=>l.type==='text');text.visible=true;text.text='   ';}
 if(variant==='all')p.catalog.layouts.forEach(hide);
 validateCatalogProduct(p);return p;
}
function parseStored(buffer){
 const b=Buffer.from(buffer),out=[];let off=0;
 while(b.readUInt32LE(off)===0x04034b50){
  const size=b.readUInt32LE(off+18),nl=b.readUInt16LE(off+26),ex=b.readUInt16LE(off+28),start=off+30+nl+ex;assert.equal(ex,0);
  out.push({name:b.subarray(off+30,off+30+nl).toString(),data:b.subarray(start,start+size)});off=start+size;
 }
 assert.equal(b.readUInt32LE(off),0x02014b50);return out;
}
async function exercise(variant,fail){
 const p=fixture(variant);if(fail==='raster')p.catalog.typeSnapshot.surfaces[12].dpi=12000;
 const before=structuredClone(p),catalog=p.catalog,fonts=[],calls=[],messages=[],busy=[],errs=[],outputs=[];let retained=0;
 const run=fn('handleCalendarExport',{catalog,draft:p,selectedColor:catalog.typeSnapshot.colors.find(x=>x.id==='white'),assertCalendarRasterBudget,getSurfaceLayout,layersFromLayout,layersForColor,layerDrawsInk,requireExportFonts:async(l)=>{fonts.push(l);if(fail==='font'&&fonts.length===5)throw Error('font-fault');},composeBlob:async(l,opts)=>{calls.push({layers:l,opts});if(fail==='bytes'&&calls.length===5)return {size:128*1024*1024+1,arrayBuffer:async()=>{retained++;throw Error('oversized retention') }};return new Blob(['page-'+calls.length]);},normalizeCalendarYear,createZip,safeFileName,onExport:async(blob,name)=>{outputs.push({blob,name});if(fail==='download')throw Error('download-fault');},setBusy:x=>busy.push(x),setMessage:x=>messages.push(x),onNotify:(...x)=>errs.push(x)});
 await run();assert.deepEqual(p,before);assert.deepEqual(busy,[true,false]);assert.equal(messages[0],'Đang tạo bộ lịch 13 trang…');assert.equal(retained,0);
 const expectedLayers=p.catalog.layouts.map(l=>layersForColor({...l,layers:layersFromLayout(l)},'white','#ffffff'));assert.deepEqual(fonts,expectedLayers.slice(0,fonts.length));assert.deepEqual(calls.map(x=>x.layers),expectedLayers.slice(0,calls.length));for(const c of calls)assert.deepEqual(c.opts,{width:794,height:1123,zoneHeightMm:297,strict:true,printDpi:96});
 if(fail){assert.equal(messages.at(-1),'');assert.equal(errs.length,1);assert.equal(errs[0][1].error,true);assert.match(errs[0][0],fail==='raster'?/Trang lịch vượt giới hạn/:fail==='font'?/font-fault/:fail==='bytes'?/128 MiB/:/download-fault/);assert.equal(fonts.length,fail==='raster'?0:fail==='download'?13:5);assert.equal(calls.length,fail==='raster'?0:fail==='font'?4:fail==='bytes'?5:13);assert.equal(outputs.length,fail==='download'?1:0);return messages.at(-1);}
 assert.equal(errs.length,0);assert.equal(fonts.length,13);assert.equal(calls.length,13);assert.equal(outputs.length,1);assert.equal(outputs[0].name,'qa-lich-tet-2027.zip');
 const entries=parseStored(await outputs[0].blob.arrayBuffer());assert.deepEqual(entries.map(x=>x.name),[...names,'manifest.json']);assert.deepEqual(entries.slice(0,13).map(x=>x.data.toString()),Array.from({length:13},(_,i)=>'page-'+(i+1)));const manifest=JSON.parse(entries[13].data);
 assert.equal(manifest.year,2027);assert.deepEqual(manifest.pages.map(x=>x.surfaceId),ids);for(const page of manifest.pages){assert.equal(page.dpi,96);assert.deepEqual([page.width,page.height],[794,1123]);}
 return messages.at(-1);
}
test('calendar ZIP complete layers retain original success',async()=>assert.equal(await exercise('full'),generic));
test('calendar ZIP names hidden May without blocking',async()=>assert.equal(await exercise('hidden'),note(['Tháng 5'])));
test('calendar ZIP names resolved empty color override despite stored image',async()=>assert.equal(await exercise('override'),note(['Tháng 5'])));
test('calendar ZIP names multiple structural blanks in canonical export order',async()=>assert.equal(await exercise('multiple'),note(['Bìa','Tháng 5','Tháng 12'])));
test('calendar ZIP names all thirteen structural blanks and preserves output',async()=>assert.equal(await exercise('all'),note(['Bìa',...Array.from({length:12},(_,i)=>'Tháng '+(i+1))])));
test('calendar ZIP keeps font failure and never reports success',async()=>assert.equal(await exercise('hidden','font'),''));
test('calendar ZIP keeps encoded-byte and download failure paths',async()=>{assert.equal(await exercise('hidden','bytes'),'');assert.equal(await exercise('hidden','download'),'');});
test('calendar ZIP keeps oversized raster preflight before any compose',async()=>assert.equal(await exercise('hidden','raster'),''));
