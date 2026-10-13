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
  const beforeCalendar=structuredClone(calendar);
  const calendarMarkup=renderToStaticMarkup(createElement(ProductEditor,{...callbacks,product:calendar}));
  assert.match(calendarMarkup,/<option value="month-12" selected="">Tháng 12<\/option>/);
  assert.match(calendarMarkup,/class="pod-print-stage" style="aspect-ratio:210 \/ 297"/);
  assert.match(calendarMarkup,/<div class="pod-layer-box[^>]*><img src="\/samples\/design\.png"/);
  assert.doesNotMatch(calendarMarkup,/THÁNG 12/,'stored flat artwork has no implicitly authored date title');
  assert.deepEqual(calendar,beforeCalendar,'whole editor read does not synthesize or persist missing layouts');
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


for (const allDisabled of [false, true]) {
 test(`actual year UI and API preserve calibrated titles and regenerate safe correct weekdays with allDisabled=${allDisabled}`, async t => {
  const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const {default: sharp} = await import('sharp');
  const {startServer} = await import('../server/index.mjs');
  const {createProductType, createCatalogProduct, validateCatalogProduct} = await import('../shared/catalog.mjs');
  const {fitLayerToSurfaces,resolvePrintSurface} = await import('../shared/print-layout.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-calendar-year-fit-'));
  const app = await startServer({dataDir: dir});
  t.after(async () => {await app.close(); await fs.rm(dir, {recursive: true, force: true});});
  const png = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'year-fit.png', dataUrl: 'data:image/png;base64,' + png.toString('base64')});
  const type = createProductType('calendar', 'calibrated-calendar'); type.calendarYear = 2027;
  const product = createCatalogProduct(type, {id: 'year-design', title: 'Year', imageUrl: asset.url}, {id: 'calibrated-product'});
  product.catalog.typeSnapshot.surfaces.forEach(surface => {surface.safeInsetMm = 20;});
  if (allDisabled) product.catalog.variants.forEach(variant => {variant.enabled = false;});
  const february = product.catalog.typeSnapshot.surfaces.find(surface => surface.month === 2);
  product.catalog.typeSnapshot.sizes[0].surfaceOverrides = Object.fromEntries(product.catalog.typeSnapshot.surfaces.map(surface => [surface.id, {widthMm: 180, heightMm: 250}]));
  const resolvedFebruary = {...february, ...product.catalog.typeSnapshot.sizes[0].surfaceOverrides[february.id]};
  product.catalog.selectedSurfaceId = february.id;
  for (const layout of product.catalog.layouts) {
   const base = product.catalog.typeSnapshot.surfaces.find(item => item.id === layout.surfaceId);
   const surface = {...base, ...product.catalog.typeSnapshot.sizes[0].surfaceOverrides[base.id]};
   layout.layers = layout.layers.map(layer => fitLayerToSurfaces(layer, [surface]));
   layout.placement = fitLayerToSurfaces(layout.placement, [surface]);
  }
  const layout = product.catalog.layouts.find(item => item.surfaceId === february.id);
  const personal = {...layout.layers.find(layer => layer.type === 'text'), id: 'personal-year-overlay', text: 'Keep my words', locked: false, autoContrast: false, color: '#ff0000'};
  const userPrefixLayers = ['calendar-date-user', 'calendar-weekday-user'].map(id => ({...personal, id}));
  layout.layers.push(personal, ...userPrefixLayers);
  validateCatalogProduct(product);
  const before = structuredClone(product);
  const historic = {id: 'year-fit-history', productId: product.id, imageUrl: asset.url, status: 'approved', templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', view: 'front', surfaceId: february.id, product: before}};
  await app.store.upsert('mockups', historic);
  const editorSource = ts.createSourceFile('editor.tsx', readFileSync(new URL('../src/editor/ProductEditor.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let yearHandler;
  function visit(node) {
   if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(editorSource) === 'NumberField' && node.attributes.properties.some(attribute => attribute.name?.getText(editorSource) === 'label' && attribute.initializer?.text === 'Năm lịch')) {
    yearHandler = node.attributes.properties.find(attribute => attribute.name?.getText(editorSource) === 'onChange').initializer.expression;
   }
   ts.forEachChild(node, visit);
  }
  visit(editorSource); assert.ok(yearHandler, 'actual year field exists');
  const handlerCode = ts.transpileModule(`const change=${yearHandler.getText(editorSource)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  let updated;
  function actual(name, bindings) {
   let declaration; function find(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) declaration = node; ts.forEachChild(node, find); } find(editorSource); assert.ok(declaration, name);
   const code = ts.transpileModule(declaration.getText(editorSource), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
   return Function(...Object.keys(bindings), code + ';return ' + name)(...Object.values(bindings));
  }
  const surfaceExportSize = actual('surfaceExportSize', {});
  const assertCalendarRasterBudget = actual('assertCalendarRasterBudget', {calendarPageOrder, resolvePrintSurface, surfaceExportSize});
  const syncCatalogProduct = actual('syncCatalogProduct', {resolvePrintSurface, getSurfaceLayout: actual('getSurfaceLayout', {}), surfaceExportSize});
  const changeCalendarYear = actual('changeCalendarYear', {syncCatalogProduct, catalog: product.catalog, draft: product, updateCalendarYear, assertCalendarRasterBudget, updateCatalog: next => {updated = next;}, onNotify: message => assert.fail(message)});
  const change = Function('changeCalendarYear', handlerCode + ';return change;')(changeCalendarYear);
  change(2028);
  const updatedLayout = updated.layouts.find(item => item.surfaceId === february.id);
  assert.deepEqual(updatedLayout.layers.filter(layer => layer.type === 'image' || layer.id === personal.id), layout.layers.filter(layer => layer.type === 'image' || layer.id === personal.id));
  for (const old of layout.layers.filter(layer => layer.id.startsWith('calendar-weekday-') || layer.id === 'calendar-month-title')) {
   const next = updatedLayout.layers.find(layer => layer.id === old.id);
   for (const key of ['x', 'y', 'width', 'height', 'rotation', 'font', 'color', 'autoContrast']) assert.equal(next[key], old[key]);
  }
  for (const user of userPrefixLayers) assert.deepEqual(updatedLayout.layers.find(layer => layer.id === user.id), user, 'user IDs sharing a calendar prefix are preserved exactly');
  assert.equal(updatedLayout.layers.find(layer => layer.id === 'calendar-month-title').text, 'THÁNG 2 · 2028');
  const expectedDates = createCalendarLayers(february, 2028).filter(layer => /^calendar-date-\d+$/.test(layer.id)).map(layer => fitLayerToSurfaces(layer, [resolvedFebruary]));
  const dates = updatedLayout.layers.filter(layer => /^calendar-date-\d+$/.test(layer.id));
  assert.equal(dates.length, 29);
  for (const expected of expectedDates) {
   const actual = dates.find(layer => layer.id === expected.id);
   for (const key of ['text', 'x', 'y', 'width', 'height', 'rotation']) assert.equal(actual[key], expected[key], 'new-year weekday placement fits revised safe bounds');
  }
  assert.notDeepEqual(dates.find(layer => layer.id === 'calendar-date-1'), layout.layers.find(layer => layer.id === 'calendar-date-1'), 'weekday change repositions January-independent February date');
  const next = {...product, catalog: updated}; validateCatalogProduct(next);
  await app.store.upsert('productTypes', next.catalog.typeSnapshot);
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(next)});
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json();
  assert.deepEqual((await app.store.get('products', saved.id)).catalog, updated);
  const {renderPrintArtworkView} = await import('../server/storefront.mjs');
  const output = await renderPrintArtworkView(app.store, {product: saved, slots: []}, {});
  const metadata = await sharp(output).metadata();
  const physicalWidth = resolvedFebruary.widthMm * resolvedFebruary.dpi / 25.4, physicalHeight = resolvedFebruary.heightMm * resolvedFebruary.dpi / 25.4;
  const renderScale = Math.min(1, 1200 / Math.max(physicalWidth, physicalHeight));
  assert.equal(metadata.width, Math.round(physicalWidth * renderScale));
  assert.equal(metadata.height, Math.round(physicalHeight * renderScale));
  const {data, info} = await sharp(output).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.equal(data[3], 0, 'production PNG keeps the safe corner transparent');
  assert.ok(data.some((value, index) => index % info.channels === 3 && value > 10), 'production PNG contains actual date/photo ink');
  assert.deepEqual(await app.store.get('mockups', historic.id), historic);
  assert.deepEqual(await fs.readFile((await app.store.assetById(asset.id)).path), png);
  assert.deepEqual(product, before);
 });
}


test('year change creates missing month with safe authored layers and legacy placement across disabled retained dimensions', async t => {
 const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
 const {createProductType, createCatalogProduct, validateCatalogProduct} = await import('../shared/catalog.mjs');
 const {fitLayerToSurfaces,resolvePrintSurface} = await import('../shared/print-layout.mjs');
 const {startServer} = await import('../server/index.mjs');
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-calendar-missing-size-')), app = await startServer({dataDir: dir});
 t.after(async () => {await app.close(); await fs.rm(dir, {recursive: true, force: true});});
 const type = createProductType('calendar', 'missing-year-calendar'); type.calendarYear = 2027;
 type.surfaces.forEach(surface => {surface.safeInsetMm = 20;});
 type.sizes[0].surfaceOverrides = Object.fromEntries(type.surfaces.map(surface => [surface.id, {widthMm: 100, heightMm: 180}]));
 const small = {...type.sizes[0], id: 'disabled-small', name: 'Small', surfaceOverrides: Object.fromEntries(type.surfaces.map(surface => [surface.id, {widthMm: 60, heightMm: 80}]))};
 type.sizes.push(small);
 type.combinations.push(...type.colors.map(color => ({colorId: color.id, sizeId: small.id, enabled: true})));
 const product = createCatalogProduct(type, {id: 'missing-year-design', title: 'Missing', imageUrl: ''}, {id: 'missing-year-product'});
 product.catalog.variants.forEach(variant => {if (variant.sizeId === small.id) variant.enabled = false;});
 for (const layout of product.catalog.layouts) {
  const surface = type.surfaces.find(item => item.id === layout.surfaceId);
  const enabledSurface = {...surface, ...type.sizes[0].surfaceOverrides[surface.id]}, disabledSurface = {...surface, ...small.surfaceOverrides[surface.id]};
  layout.layers = layout.layers.map(layer => fitLayerToSurfaces(layer, [enabledSurface]));
  layout.placement = fitLayerToSurfaces(layout.placement, [enabledSurface, disabledSurface]);
 }
 const month = type.surfaces.find(surface => surface.month === 2);
 product.catalog.selectedSurfaceId = month.id;
 product.catalog.layouts = product.catalog.layouts.filter(layout => layout.surfaceId !== month.id);
 const before = structuredClone(product);
 const next = {...product, catalog: updateCalendarYear(product.catalog, 2028, product.artworkUrl, product.designId)};
 assert.equal(next.catalog.selectedSurfaceId, month.id);
 const added = next.catalog.layouts.find(layout => layout.surfaceId === month.id);
 assert.equal(added.layers.filter(layer => /^calendar-date-\d+$/.test(layer.id)).length, 29);
 assert.equal(validateCatalogProduct(next), next);
 assert.ok(added.placement.x >= 20 / 60 - 1e-9, 'legacy placement honors disabled retained smaller size');
 await app.store.upsert('productTypes', next.catalog.typeSnapshot);
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(next)});
 assert.equal(response.status, 200, await response.clone().text());
 const saved = await response.json();
 assert.deepEqual((await app.store.get('products', saved.id)).catalog, next.catalog);
 assert.deepEqual(product, before);
});


test('custom calendar batch API creates safe generated layers for exactly the selected enabled size set', async t => {
 const fs = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
 const {default: sharp} = await import('sharp');
 const {createProductType, validateCatalogProduct} = await import('../shared/catalog.mjs');
 const {startServer} = await import('../server/index.mjs');
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-calendar-batch-safe-')), app = await startServer({dataDir: dir});
 t.after(async () => {await app.close(); await fs.rm(dir, {recursive: true, force: true});});
 const png = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
 const asset = await app.store.saveAsset({name: 'batch-safe.png', dataUrl: 'data:image/png;base64,' + png.toString('base64')});
 const type = createProductType('calendar', 'custom-batch-calendar'); type.calendarYear = 2028;
 type.surfaces.forEach(surface => {Object.assign(surface, {widthMm: 100, heightMm: 100, safeInsetMm: 20});});
 type.sizes.push({...type.sizes[0], id: 'narrow-calendar', name: 'Narrow', surfaceOverrides: Object.fromEntries(type.surfaces.map(surface => [surface.id, {widthMm: 60, heightMm: 80}]))});
 type.combinations.push(...type.colors.map(color => ({colorId: color.id, sizeId: 'narrow-calendar', enabled: true})));
 const design = {id: 'custom-batch-design', title: 'Custom calendar', imageUrl: asset.url, createdAt: '2026-10-07', tags: []};
 const before = structuredClone({type, design});
 const post = (route, body) => fetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
 for (const [collection, record] of [['productTypes', type], ['designs', design]]) {
  const response = await post(`/api/records/${collection}`, record);
  assert.equal(response.status, 200, await response.clone().text());
 }
 const response = await post('/api/catalog/batch', {batchId: 'custom-calendar-batch', designId: design.id, items: [
  {typeId: type.id, productId: 'selected-base-calendar', colorIds: [type.colors[0].id], sizeIds: [type.sizes[0].id]},
  {typeId: type.id, productId: 'selected-both-calendar', colorIds: [type.colors[0].id], sizeIds: type.sizes.map(size => size.id)},
 ]});
 assert.equal(response.status, 200, await response.clone().text());
 const result = await response.json(); assert.deepEqual(result.errors, []);
 assert.equal(result.products.length, 2);
 for (const product of result.products) {
  assert.equal(validateCatalogProduct(product), product);
  assert.equal(product.catalog.layouts.length, 13);
  assert.equal(product.catalog.typeSnapshot.calendarYear, 2028);
  assert.deepEqual(await app.store.get('products', product.id), product);
 }
 const base = result.products.find(product => product.id === 'selected-base-calendar');
 const both = result.products.find(product => product.id === 'selected-both-calendar');
 assert.ok(base.catalog.layouts[0].layers[0].width > both.catalog.layouts[0].layers[0].width, 'an unselected narrower size does not constrain the base-only product');
 assert.deepEqual(base.catalog.variants.map(variant => variant.sizeId), [type.sizes[0].id]);
 assert.equal(both.catalog.layouts[2].layers.filter(layer => /^calendar-date-\d+$/.test(layer.id)).length, 29);
 assert.deepEqual(await fs.readFile((await app.store.assetById(asset.id)).path), png);
 assert.deepEqual({type, design}, before);
});


test('default calendar creation preserves exact native generated coordinates', async () => {
 const {createProductType, createCatalogProduct} = await import('../shared/catalog.mjs');
 const type = createProductType('calendar', 'exact-default-calendar'); type.calendarYear = 2028;
 const design = {id: 'exact-default-design', title: 'Default', imageUrl: '/samples/default.png'};
 const product = createCatalogProduct(type, design, {id: 'exact-default-product'});
 for (const surface of type.surfaces) assert.deepEqual(product.catalog.layouts.find(layout => layout.surfaceId === surface.id).layers, createCalendarLayers(surface, type.calendarYear, design.imageUrl, design.id));
});
