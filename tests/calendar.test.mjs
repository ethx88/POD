import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {calendarDates, calendarPageOrder, createCalendarLayers, createCalendarSurfaces, updateCalendarYear} from '../shared/calendar.mjs';
const source=readFileSync(new URL('../src/lib/zip-archive.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {createZip,crc32}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('calendar has A4 cover and 12 ordered months, independent of randomized IDs',()=>{
 const surfaces=createCalendarSurfaces(2028);
 assert.equal(surfaces.length,13);
 assert.deepEqual(surfaces.map(s=>s.id),['cover',...Array.from({length:12},(_,i)=>`month-${String(i+1).padStart(2,'0')}`)]);
 const randomized=surfaces.map((s,i)=>({...s,id:`random-${i}`})).reverse();
 assert.deepEqual(calendarPageOrder(randomized).map(s=>s.month??0),Array.from({length:13},(_,i)=>i));
 for(const s of surfaces) assert.deepEqual([s.widthMm,s.heightMm,s.dpi,s.safeInsetMm,s.views],[210,297,300,3,['front']]);
});

test('UTC calendar handles leap years, Monday start and all dates as editable locked text',()=>{
 assert.equal(calendarDates(2028,2).length,29);
 assert.equal(calendarDates(2027,2).length,28);
 assert.equal(calendarDates(2100,2).length,28);
 assert.equal(calendarDates(2000,2).length,29);
 assert.deepEqual(calendarDates(2026,6)[0],{day:1,column:0,row:0});
 for(let month=1;month<=12;month++) {
  const layers=createCalendarLayers({...createCalendarSurfaces()[month],id:'random'},2028,'photo.png');
  const dates=layers.filter(l=>l.id.startsWith('calendar-date-'));
  assert.equal(dates.length,calendarDates(2028,month).length);
  assert.ok(dates.every(l=>l.type==='text'&&l.locked&&l.font==='Be Vietnam Pro'&&l.y+l.height<=1));
  assert.equal(layers[0].src,'photo.png');
 }
});

test('changing year preserves user and photo layers, metadata, selected page, and input state',()=>{
 const surfaces=createCalendarSurfaces().map((s,i)=>({...s,id:`custom-${i}`}));
 const photo={...createCalendarLayers(surfaces[2],2028,'photo.png')[0],x:.2,locked:true};
 const user={...createCalendarLayers(surfaces[0],2028)[0],id:'user-title',text:'My words'};
 const catalog={typeSnapshot:{surfaces,calendarYear:2028},selectedSurfaceId:'custom-2',layouts:[{surfaceId:'custom-2',artworkUrl:'photo.png',layers:[photo,user,...createCalendarLayers(surfaces[2],2028).filter(l=>l.type==='text')]}]};
 const before=JSON.stringify(catalog);
 const next=updateCalendarYear(catalog,2027,'fallback.png');
 assert.equal(JSON.stringify(catalog),before);
 assert.equal(next.selectedSurfaceId,'custom-2');
 assert.equal(next.layouts.length,13);
 assert.deepEqual(next.layouts[2].layers.slice(0,2),[photo,user]);
 assert.equal(next.layouts[2].layers.filter(l=>l.id.startsWith('calendar-date-')).length,28);
 assert.ok(next.layouts[2].layers.some(l=>l.text==='THÁNG 2 · 2027'));
 const reopened=JSON.parse(JSON.stringify(next));
 assert.equal(reopened.selectedSurfaceId,'custom-2');
 assert.equal(reopened.layouts[2].layers[0].x,.2);
 assert.equal(reopened.layouts[2].layers.filter(l=>l.id.startsWith('calendar-date-')).length,28);
});

test('ZIP stored records, CRC, UTF8 names and directory offsets are valid',async()=>{
 assert.equal(crc32(new TextEncoder().encode('123456789')),0xcbf43926);
 const entries=[{name:'00-cover.png',data:new Uint8Array([137,80,78,71])},{name:'manifest.json',data:new TextEncoder().encode('{"year":2028}')},{name:'tháng.txt',data:new TextEncoder().encode('Nội dung')}];
 const bytes=new Uint8Array(await createZip(entries).arrayBuffer());
 const view=new DataView(bytes.buffer);let offset=0;const offsets=[];
 for(const entry of entries) {
  offsets.push(offset);assert.equal(view.getUint32(offset,true),0x04034b50);assert.equal(view.getUint16(offset+6,true),0x800);assert.equal(view.getUint16(offset+8,true),0);
  const length=view.getUint16(offset+26,true),size=view.getUint32(offset+18,true);
  assert.equal(new TextDecoder().decode(bytes.slice(offset+30,offset+30+length)),entry.name);
  assert.equal(view.getUint32(offset+14,true),crc32(entry.data));
  assert.deepEqual(bytes.slice(offset+30+length,offset+30+length+size),entry.data);
  offset+=30+length+size;
 }
 const directoryOffset=offset;
 for(let i=0;i<entries.length;i++) {assert.equal(view.getUint32(offset,true),0x02014b50);assert.equal(view.getUint32(offset+42,true),offsets[i]);offset+=46+view.getUint16(offset+28,true);}
 assert.equal(view.getUint32(offset,true),0x06054b50);assert.equal(view.getUint16(offset+10,true),entries.length);assert.equal(view.getUint32(offset+16,true),directoryOffset);assert.equal(bytes.length,offset+22);
 assert.throws(()=>createZip([{name:'../bad',data:new Uint8Array()}]),/Invalid/);
 assert.throws(()=>createZip([entries[0],entries[0]]),/Invalid/);
});

test('actual editor reopens a back-only selected surface and calendar missing layouts safely',async()=>{
 const {createServer}=await import('vite');
 const {createElement}=await import('react');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {createProductType,createCatalogProduct,validateCatalogProduct}=await import('../shared/catalog.mjs');
 const server=await createServer({server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
 try {
  const {ProductEditor}=await server.ssrLoadModule('/src/editor/ProductEditor.tsx');
  const design={id:'design',title:'Design',imageUrl:'/samples/design.png',createdAt:'2026-10-02',tags:[]};
  const callbacks={designs:[design],onBack(){},onSave(){},onExport(){},onNotify(){},onDuplicate(){},onDelete(){}};
  const type=createProductType('tshirt','tee','Tee');
  const product=createCatalogProduct(type,design,{id:'editor-back'});
  product.catalog.selectedSurfaceId=type.surfaces.find(s=>s.views.includes('back')).id;
  const markup=renderToStaticMarkup(createElement(ProductEditor,{...callbacks,product}));
  assert.match(markup,/Mặt sau/);
  assert.match(markup,new RegExp(`<option value="${product.catalog.selectedSurfaceId}" selected="">`));
  const calendarType=createProductType('calendar','cal','Calendar');
  const calendar=createCatalogProduct(calendarType,design,{id:'editor-calendar'});
  calendar.catalog.layouts=[];
  calendar.catalog.selectedSurfaceId=calendarType.surfaces[12].id;
  const calendarMarkup=renderToStaticMarkup(createElement(ProductEditor,{...callbacks,product:calendar}));
  assert.match(calendarMarkup,/THÁNG 12/);
  const revised=updateCalendarYear(calendar.catalog,2028,design.imageUrl,design.id);
  assert.doesNotThrow(()=>validateCatalogProduct({...calendar,catalog:revised}));
 } finally {await server.close();}
});


test('year change retains user overlay z-order and inserts leap day below the overlay',()=>{
 const surfaces=createCalendarSurfaces();
 const base=createCalendarLayers(surfaces[2],2027,'photo.png');
 const overlay={...base.find(layer=>layer.type==='text'),id:'user-overlay',text:'Above dates',locked:false};
 const middle={...overlay,id:'user-middle',text:'Between dates'};
 const oldLayers=[...base.slice(0,15),middle,...base.slice(15),overlay];
 const catalog={typeSnapshot:{surfaces,calendarYear:2027},layouts:[{surfaceId:surfaces[2].id,artworkUrl:'photo.png',layers:oldLayers}]};
 const next=updateCalendarYear(catalog,2028);
 const layers=next.layouts[2].layers;
 assert.deepEqual(layers.at(-1),overlay);
 assert.equal(layers.filter(layer=>layer.id.startsWith('calendar-date-')).length,29);
 assert.equal(layers.at(-2).id,'calendar-date-29');
 assert.deepEqual(layers.filter(layer=>layer.id!=='calendar-date-29').map(layer=>layer.id),oldLayers.map(layer=>layer.id));
 assert.deepEqual(layers.find(layer=>layer.id==='user-middle'),middle);
 const common=updateCalendarYear(next,2027).layouts[2].layers;
 assert.deepEqual(common.map(layer=>layer.id),oldLayers.map(layer=>layer.id));
 assert.equal(common.filter(layer=>layer.id.startsWith('calendar-date-')).length,28);
 assert.deepEqual(catalog.layouts[0].layers,oldLayers);
});

test('calendar automatic contrast is explicit, immutable and preserves manual color and style across years',async()=>{
 const {layersForColor,resolveLayerTextColor,visualLayer}=await import('../shared/print-layout.mjs');
 const surface=createCalendarSurfaces()[2];
 const generated=createCalendarLayers(surface,2027);
 assert.ok(generated.every(layer=>layer.type==='text'&&layer.autoContrast===true));
 const layout={surfaceId:surface.id,artworkUrl:'',layers:generated};
 const before=JSON.stringify(layout);
 assert.ok(layersForColor(layout,'white','#ffffff').every(layer=>layer.color==='#292d27'));
 assert.ok(layersForColor(layout,'navy','#24314b').every(layer=>layer.color==='#ffffff'));
 assert.ok(layersForColor(layout,'black','#1d1d1f').every(layer=>layer.color==='#ffffff'));
 assert.equal(JSON.stringify(layout),before);
 const automatic=generated.find(layer=>layer.id==='calendar-date-1');
 const manual={...automatic,autoContrast:false,color:'#292d27',font:'Lora',weight:700,sizePt:21,tracking:4,locked:false};
 const legacy={...automatic};delete legacy.autoContrast;
 assert.equal(resolveLayerTextColor(manual,'#24314b'),'#292d27');
 assert.equal(resolveLayerTextColor(legacy,'#24314b'),'#292d27');
 assert.notDeepEqual(visualLayer(automatic),visualLayer(manual),'opting out with the same stored color changes dark-paper pixels');
 const layers=generated.map(layer=>layer.id===manual.id?manual:layer.id==='calendar-date-2'?{...layer,autoContrast:false,color:'#ff0000'}:layer);
 const catalog={typeSnapshot:{surfaces:createCalendarSurfaces(),calendarYear:2027},layouts:[{...layout,layers}]};
 const updated=updateCalendarYear(catalog,2028);
 const dates=updated.layouts[2].layers;
 const retained=dates.find(layer=>layer.id===manual.id);
 for(const key of ['autoContrast','color','font','weight','sizePt','tracking','locked'])assert.equal(retained[key],manual[key]);
 assert.equal(resolveLayerTextColor(retained,'#24314b'),'#292d27');
 assert.equal(resolveLayerTextColor(dates.find(layer=>layer.id==='calendar-date-2'),'#24314b'),'#ff0000');
 assert.equal(dates.find(layer=>layer.id==='calendar-date-29').autoContrast,true);
 assert.equal(dates.filter(layer=>layer.id.startsWith('calendar-date-')).length,29);
 const legacyCatalog={...catalog,layouts:[{...layout,layers:generated.map(layer=>{const copy={...layer};delete copy.autoContrast;return copy;})}]};
 const legacyUpdated=updateCalendarYear(legacyCatalog,2028);
 assert.equal(legacyUpdated.layouts[2].layers.find(layer=>layer.id==='calendar-date-1').autoContrast,undefined,'old records do not infer whether a color was manual');
});

test('actual calendar stage resolves contrast and color picker explicitly disables automatic ink',async()=>{
 const {createServer}=await import('vite');
 const {createElement}=await import('react');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {createProductType,createCatalogProduct,validateCatalogProduct}=await import('../shared/catalog.mjs');
 const {layersForColor}=await import('../shared/print-layout.mjs');
 const server=await createServer({server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},plugins:[{name:'test-calendar-text-properties',enforce:'pre',transform(code,id){if(id.endsWith('/src/editor/ProductEditor.tsx'))return `${code}\nexport {TextProperties};`;}}]});
 try {
  const {ProductEditor,TextProperties}=await server.ssrLoadModule('/src/editor/ProductEditor.tsx');
  const type=createProductType('calendar','contrast-calendar');
  const design={id:'contrast-design',title:'Contrast',imageUrl:'/samples/contrast.png',createdAt:'2026-10-02',tags:[]};
  const product=createCatalogProduct(type,design,{id:'contrast-product'});
  product.catalog.selectedSurfaceId=type.surfaces[2].id;
  const callbacks={designs:[design],onBack(){},onSave(){},onExport(){},onNotify(){},onDuplicate(){},onDelete(){}};
  for(const [id,hex,ink] of [['white','#ffffff','#292d27'],['navy','#24314b','#ffffff'],['black','#1d1d1f','#ffffff']]) {
   product.catalog.selectedColorId=id;product.color=hex;
   const markup=renderToStaticMarkup(createElement(ProductEditor,{...callbacks,product}));
   assert.ok(markup.includes(`color:${ink};text-align:center`),'the real layer boxes paint contrast ink');
   assert.match(markup,/THÁNG 2/);
  }
  const raw=product.catalog.layouts[2].layers.find(layer=>layer.id==='calendar-date-1');
  const shown=layersForColor(product.catalog.layouts[2],'black','#1d1d1f').find(layer=>layer.id===raw.id);
  let patch;
  const controls=TextProperties({layer:shown,onPatch(value){patch=value;}});
  const findColorField=node=>{
   if(!node||typeof node!=='object')return undefined;
   if(node.props?.label==='Màu chữ')return node;
   for(const child of [node.props?.children].flat(Infinity)){const found=findColorField(child);if(found)return found;}
  };
  const field=findColorField(controls);assert.ok(field);assert.equal(field.props.value,'#ffffff');
  const lightControls=TextProperties({layer:{...raw,color:'#292d27'},onPatch(value){patch=value;}});
  const lightField=findColorField(lightControls);assert.equal(lightField.props.value,'#292d27');
  lightField.props.onChange('#292d27');
  assert.deepEqual(patch,{color:'#292d27',autoContrast:false});
  product.catalog.layouts[2].layers=product.catalog.layouts[2].layers.map(layer=>layer.id===raw.id?{...layer,...patch}:layer);
  assert.equal(layersForColor(product.catalog.layouts[2],'black','#1d1d1f').find(layer=>layer.id===raw.id).color,'#292d27');
  assert.doesNotThrow(()=>validateCatalogProduct(product));
  const invalid=structuredClone(product);invalid.catalog.layouts[2].layers.find(layer=>layer.type==='text').autoContrast='yes';
  assert.throws(()=>validateCatalogProduct(invalid),/autoContrast/);
 } finally {await server.close();}
});
