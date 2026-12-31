import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deflateSync, inflateSync} from 'node:zlib';
import test from 'node:test';
import ts from 'typescript';
import {withPngPrintDensity} from '../src/lib/png-print-density.ts';
import {createZip} from '../src/lib/zip-archive.ts';
import {layerDrawsInk} from '../shared/print-layout.mjs';

const sig=Buffer.from([137,80,78,71,13,10,26,10]);
const rgba=Buffer.from([0,12,34,56,255,80,90,100,128]); // filter 0, two pixels
// Independent bitwise CRC, rather than the product's lookup table.
function crc(bytes) {
  let c=0xffffffff;
  for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}
  return (c^0xffffffff)>>>0;
}
function chunk(type,value=Buffer.alloc(0)) {
  const data=Buffer.from(value),head=Buffer.alloc(8),tail=Buffer.alloc(4);
  head.writeUInt32BE(data.length);head.write(type,4,'ascii');tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4),data])));
  return Buffer.concat([head,data,tail]);
}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(2);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;
const head=chunk('IHDR',ihdr),pixels=chunk('IDAT',deflateSync(rgba)),end=chunk('IEND'),note=chunk('tEXt',Buffer.from('Test\0Synthetic'));
const without=Buffer.concat([sig,head,note,pixels,end]);
const blob=bytes=>new Blob([bytes],{type:'image/png'});
const bytes=async b=>Buffer.from(await b.arrayBuffer());
function phys(x,y=x,unit=1){const data=Buffer.alloc(9);data.writeUInt32BE(x);data.writeUInt32BE(y,4);data[8]=unit;return chunk('pHYs',data);}
function parse(data){
  assert.deepEqual(data.subarray(0,8),sig);
  const chunks=[];
  for(let at=8;at<data.length;){assert.ok(at+12<=data.length);const n=data.readUInt32BE(at),stop=at+12+n;assert.ok(stop<=data.length);
    const type=data.toString('ascii',at+4,at+8),payload=data.subarray(at+8,stop-4);
    assert.equal(data.readUInt32BE(stop-4),crc(data.subarray(at+4,stop-4)));
    chunks.push({type,payload,raw:data.subarray(at,stop)});at=stop;
  }
  return chunks;
}
function check(data,ppm,expectedNonDensity=without){
  const cs=parse(data),physRows=cs.filter(c=>c.type==='pHYs');
  assert.equal(physRows.length,1);
  assert.ok(cs.indexOf(physRows[0])<cs.findIndex(c=>c.type==='IDAT'));
  const d=physRows[0].payload;assert.equal(d.length,9);assert.deepEqual([d.readUInt32BE(0),d.readUInt32BE(4),d[8]],[ppm,ppm,1]);
  assert.deepEqual(Buffer.concat([sig,...cs.filter(c=>c.type!=='pHYs').map(c=>c.raw)]),expectedNonDensity);
  assert.deepEqual(inflateSync(Buffer.concat(cs.filter(c=>c.type==='IDAT').map(c=>c.payload))),rgba);
}

test('insert one legal pHYs for explicit 300, 96 and 150 DPI without changing any other PNG byte',async()=>{
  for(const [dpi,ppm] of [[300,11811],[96,3780],[150,5906]]){
    const original=blob(without),tagged=await withPngPrintDensity(original,dpi);
    assert.equal(tagged.type,'image/png');assert.equal(tagged.size,original.size+21);
    check(await bytes(tagged),ppm);assert.deepEqual(await bytes(original),without);
  }
});
test('replace existing density/aspect metadata in place, and keep same density as exact identity',async()=>{
  const existing=Buffer.concat([sig,head,note,phys(72,96,0),pixels,end]),old=blob(existing);
  const tagged=await withPngPrintDensity(old,300);
  assert.equal(tagged.size,old.size);check(await bytes(tagged),11811);
  assert.strictEqual(await withPngPrintDensity(tagged,300),tagged);
  assert.deepEqual(await bytes(old),existing);
});
test('unencodable or historical invalid density leaves exact original Blob, no fabricated pHYs',async()=>{
  const old=blob(without);
  for(const dpi of [0,-1,NaN,Infinity,0.001,(0xffffffff+1)*.0254,Number.MAX_VALUE])
    assert.strictEqual(await withPngPrintDensity(old,dpi),old);
  check(await bytes(await withPngPrintDensity(old,.0254)),1);
  check(await bytes(await withPngPrintDensity(old,0xffffffff*.0254)),0xffffffff);
});
test('reject malformed encoder metadata and chunk structure without exporting a newly tagged invalid PNG',async()=>{
  const badCrc=Buffer.from(phys(3780));badCrc[badCrc.length-1]^=1;
  const badHead=Buffer.from(head);badHead[badHead.length-1]^=1;
  const malformed=[
    Buffer.from('not a PNG'),Buffer.concat([sig,badHead,pixels,end]),without.subarray(0,without.length-1),
    Buffer.concat([sig,head,phys(1),phys(2),pixels,end]),Buffer.concat([sig,head,pixels,phys(1),end]),
    Buffer.concat([sig,head,chunk('pHYs',Buffer.alloc(8)),pixels,end]),Buffer.concat([sig,head,badCrc,pixels,end]),
    Buffer.concat([sig,head,pixels,note,pixels,end]),Buffer.concat([without,Buffer.from([0])]),
    Buffer.concat([sig,head,end]),
  ];
  for(const data of malformed)await assert.rejects(withPngPrintDensity(blob(data),300),/PNG/);
});
function sourceFunction(file,name,bindings){
  const text=readFileSync(new URL(file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const found=[];function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found.push(node.getText(ast));ts.forEachChild(node,visit);}visit(ast);
  assert.equal(found.length,1,name);
  const code=ts.transpileModule(found[0].replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings),code+';return '+name)(...Object.values(bindings));
}
test('actual composeBlob calls native encoder once and tags only explicitly requested print density (both controlled encoder branches)',async()=>{
  for(const native of ['offscreen','html']){
    const old=blob(without),calls=[];
    const canvas=native==='offscreen'?{convertToBlob:async options=>{calls.push(options);return old;}}:{toBlob:(callback,type)=>{calls.push({type});callback(old);}};
    const compose=sourceFunction('../src/editor/layer-composite.ts','composeBlob',{composeLayers:async()=>canvas,withPngPrintDensity});
    const options={width:2,height:1,zoneHeightMm:1};
    assert.strictEqual(await compose([],options),old);assert.deepEqual(calls,[{type:'image/png'}]);
    check(await bytes(await compose([],{...options,printDpi:150})),5906);
    assert.deepEqual(calls,[{type:'image/png'},{type:'image/png'}]);
  }
});
test('actual single PNG handler requests resolved density only for explicit surface, not legacy',async()=>{
  for(const surface of [undefined,{id:'front',dpi:96}]){
    const calls=[],output=[],old=blob(without),draft={kind:'poster',title:'QA'},layers=[{id:'a'}],event=[];
    const run=sourceFunction('../src/editor/ProductEditor.tsx','handleExport',{
      layers,draft,catalog:undefined,surface,currentSide:'front',shownLayers:layers,exportSize:{width:2,height:1},zoneHeightMm:1,
      requireExportFonts:async()=>{},composeBlob:async(layers,options)=>{calls.push(options);return options.printDpi===undefined?old:withPngPrintDensity(old,options.printDpi);},
      safeFileName:()=> 'qa', onExport:async(blob,name)=>output.push({blob,name}),setMessage(){},setBusy(){},onNotify:(...v)=>event.push(v),
    });
    await run();assert.equal(event.length,0);assert.equal(calls.length,1);assert.equal(output.length,1);assert.equal(output[0].name,'qa-front.png');
    if(surface){assert.equal(calls[0].printDpi,96);check(await bytes(output[0].blob),3780);}
    else{assert.equal(Object.hasOwn(calls[0],'printDpi'),false);assert.strictEqual(output[0].blob,old);}
  }
});
test('actual calendar ZIP handler uses each resolved page DPI and checks final encoded size before retaining data',async()=>{
  const pages=Array.from({length:13},(_,i)=>({page:{id:'p'+i,pageRole:i?'month':'cover',...(i?{month:i}:{})},resolved:{widthMm:2,heightMm:1,dpi:[96,150,300][i%3]},size:{width:2,height:1}}));
  function runWith(tooLarge){
    const calls=[],outputs=[],errors=[],old=blob(without),retained=[];
    const run=sourceFunction('../src/editor/ProductEditor.tsx','handleCalendarExport',{
      catalog:{selectedColorId:'c',typeSnapshot:{calendarYear:2028}},draft:{title:'QA',color:'#ffffff'},selectedColor:{hex:'#ffffff'},
      assertCalendarRasterBudget:()=>pages,getSurfaceLayout:()=>({layers:[]}),layersFromLayout:()=>[],layersForColor:()=>[],layerDrawsInk,
      requireExportFonts:async()=>{},composeBlob:async(layers,options)=>{calls.push(options);if(tooLarge)return {size:128*1024*1024+1,arrayBuffer:async()=>{retained.push(true);throw Error('must not retain oversized final blob');}};return withPngPrintDensity(old,options.printDpi);},
      normalizeCalendarYear:x=>x,createZip,safeFileName:()=> 'qa',onExport:async(blob,name)=>outputs.push({blob,name}),setBusy(){},setMessage(){},onNotify:(...v)=>errors.push(v),
    });return {run,calls,outputs,errors,retained};
  }
  const normal=runWith(false);await normal.run();assert.deepEqual(normal.calls.map(x=>x.printDpi),pages.map(x=>x.resolved.dpi));assert.equal(normal.errors.length,0);assert.equal(normal.outputs.length,1);assert.equal(normal.outputs[0].name,'qa-2028.zip');
  const large=runWith(true);await large.run();assert.equal(large.calls.length,1);assert.equal(large.outputs.length,0);assert.deepEqual(large.retained,[]);assert.match(large.errors[0][0],/128 MiB/);
});
