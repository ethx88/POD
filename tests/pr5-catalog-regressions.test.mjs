import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import {createProductType, createCatalogProduct, validateProductType, validateCatalogProduct, validateStoreOverrides} from '../shared/catalog.mjs';
import {fitLayerToSurfaces, constrainSurfacePlacement, resolvePrintSurface} from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';

test('ready types require positive effective prices only for enabled combinations', () => {
  const type = createProductType('tshirt');
  type.status = 'ready';
  type.sizes[0].price = 0;
  assert.throws(() => validateProductType(type), /positive sale price/);
  type.sizes[0].price = .001;
  assert.throws(() => validateProductType(type), /positive sale price/);
  for (const item of type.combinations.filter(item => item.sizeId === type.sizes[0].id)) item.price = 5;
  assert.doesNotThrow(() => validateProductType(type));
  type.combinations.find(item => item.enabled).price = 0;
  assert.throws(() => validateProductType(type), /positive sale price/);
  for (const item of type.combinations.filter(item => item.sizeId === type.sizes[0].id)) item.enabled = false;
  assert.doesNotThrow(() => validateProductType(type));
  type.status = 'draft';
  type.sizes.forEach(size => {size.price = 0;});
  assert.doesNotThrow(() => validateProductType(type));
});

test('default types direct deletion to persistent archival and state ignores deleted store mappings', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-pr5-catalog-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive:true, force:true});});
  const api = (pathname, options) => fetch(`http://127.0.0.1:${app.port}${pathname}`, {headers:{'content-type':'application/json'}, ...options});
  let result = await api('/api/records/productTypes/generic-tshirt', {method:'DELETE'});
  assert.equal(result.status, 409);
  assert.match((await result.json()).error, /lưu trữ/);
  const seed = await app.store.get('productTypes', 'generic-tshirt');
  result = await api('/api/records/productTypes', {method:'POST', body:JSON.stringify({...seed, status:'archived'})});
  assert.equal(result.status, 200);
  await app.store.upsert('products', createCatalogProduct(seed, {id:'design', title:'Fixture design', imageUrl:''}, {id:'product'}));
  await app.store.upsert('stores', {id:'active-store', name:'Store', domain:'fixture.myshopify.com'});
  await app.store.upsert('remoteMaps', {id:'active-store:product',storeId:'active-store',productId:'product',remoteId:'remote'});
  await app.store.upsert('remoteMaps', {id:'gone-store:product',storeId:'gone-store',productId:'product',remoteId:'ghost'});
  let state = await (await api('/api/state')).json();
  assert.deepEqual(state.listingSummaries.map(item => item.storeId), ['active-store']);
  result = await api('/api/records/stores/active-store', {method:'DELETE'});
  assert.equal(result.status, 200);
  state = await (await api('/api/state')).json();
  assert.deepEqual(state.listingSummaries, []);
  await app.close();
  app = await startServer({dataDir});
  assert.equal((await app.store.get('productTypes','generic-tshirt')).status,'archived');
});

test('partial type update keeps skipped groups reachable and full update advances revision', async () => {
  const source = await fs.readFile(new URL('../src/pages/Products.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('Products.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const modal = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'UpdateTypeModal');
  const finalReturn = modal.body.statements.findLast(node => ts.isReturnStatement(node));
  const projection = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'projectTypeUpdateGroups');
  const text = projection.getText(ast) + '\n' + source.slice(modal.pos, finalReturn.pos) + '\nreturn {apply};\n}';
  const compiled = ts.transpileModule(text, {fileName:'Modal.tsx',compilerOptions:{jsx:ts.JsxEmit.React, target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}}).outputText;
  const type = createProductType('tshirt'); type.status='ready';
  const product = createCatalogProduct(type, {id:'design', title:'Design', imageUrl:'/assets/a11'}, {id:'product'});
  const latest = structuredClone(type); latest.revision=2; latest.updatedAt='2026-10-07T00:00:00Z'; latest.sizes.forEach(size => {size.price+=10;});
  for (const {selected, disabled} of [{selected:[false,true,false]}, {selected:[true,true,true]}, {selected:[false,false,true], disabled:true}]) {
    const input = structuredClone(product);
    if (disabled) {
      input.catalog.variants.forEach(variant => {variant.enabled=false;}); input.price=37;
      // Retained disabled variants still constrain layout geometry during a surface-only update.
      const surface = latest.surfaces[0];
      latest.sizes.at(-1).surfaceOverrides = {[surface.id]: {widthMm: 30, heightMm: 40}};
      latest.surfaces[0].safeInsetMm = 8;
    }
    let index=0, saved;
    const context = vm.createContext({structuredClone, resolvePrintSurface, validateCatalogProduct, validateStoreOverrides, fitLayerToSurfaces, constrainSurfacePlacement,
      useStudio:() => ({state:{stores:[]},notify:() => {}}),
      useState:initial => [index < 3 ? selected[index++] : initial, () => {}],
      variantsForTypeUpdate:() => structuredClone(input.catalog.variants), priceRangeForType:() => '', surfaceSummary:() => '',
      saveRecord:async (_,next) => {saved=next;}, product: input, latest,
    });
    vm.runInContext(compiled, context);
    await vm.runInContext('UpdateTypeModal({product,latest,onClose:()=>{},onSaved:()=>{}}).apply()', context);
    assert.ok(saved, 'actual modal apply must save successfully');
    assert.equal(saved.catalog.typeRevision, selected.every(Boolean) ? 2 : 1);
    assert.equal(saved.catalog.typeSnapshot.revision, saved.catalog.typeRevision);
    assert.equal(saved.catalog.variants[0].price, product.catalog.variants[0].price + (selected[1] ? 10 : 0));
    assert.ok(Number.isFinite(saved.price));
    if (disabled) {
      assert.equal(saved.price, input.price);
      assert.doesNotThrow(() => validateCatalogProduct(saved));
      assert.notDeepEqual(saved.catalog.layouts[0].placement, input.catalog.layouts[0].placement);
    }
    if (!selected.every(Boolean)) assert.ok(latest.revision > saved.catalog.typeRevision, 'update badge remains available');
  }
});


test('explicit surface selection keeps same-view panels reachable', () => {
  const type=createProductType('tshirt');
  assert.doesNotThrow(() => validateProductType(type));
  type.surfaces.push({...structuredClone(type.surfaces[0]), id:'extra-front'});
  assert.doesNotThrow(() => validateProductType(type));
  const product=createCatalogProduct(type,{id:'design',title:'Design',imageUrl:'/assets/a11'},{id:'multi-panel'});
  product.catalog.selectedSurfaceId='extra-front';
  assert.equal(resolvePrintSurface(product.catalog,'front',product.catalog.selectedSurfaceId).id,'extra-front');
  assert.equal(resolvePrintSurface(product.catalog,'front','front').id,'front');
  assert.doesNotThrow(() => validateCatalogProduct(product));
  const wrap=createProductType('mug');
  assert.doesNotThrow(() => validateProductType(wrap));
  wrap.surfaces[0].views.push('front');
  assert.throws(() => validateProductType(wrap), /Surface views must be unique/);
});

test('archive does not mask a failed save with a success notification', async () => {
  const source=await fs.readFile(new URL('../src/pages/ProductTypes.tsx', import.meta.url),'utf8');
  const ast=ts.createSourceFile('ProductTypes.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const functions=[];
  const visit=node => {if(ts.isFunctionDeclaration(node) && ['save','archive'].includes(node.name?.text)) functions.push(node.getText(ast)); ts.forEachChild(node,visit);};
  visit(ast);
  assert.equal(functions.length,2);
  const compiled=ts.transpileModule(functions.join('\n'),{fileName:'archive.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  for(const error of [new Error('revision conflict'),new Error('validation rejected'),null]) {
    const notices=[]; let context;
    context=vm.createContext({draft:createProductType('tshirt'),baseRevision:1,savingRef:{current:false},generationRef:{current:0},activeTypeRef:{current:null},clone:structuredClone,
      setSaving:()=>{},setDraft:value=>{context.draft=typeof value==='function'?value(context.draft):value;},setBaseRevision:()=>{},setDirty:()=>{},setConflict:()=>{},
      saveRecord:async (_,record)=>{if(error)throw error;return {...record,revision:2};},
      studio:{refresh:async()=>{},notify:(message,options)=>notices.push({message,error:options?.error===true})},
    });
    context.activeTypeRef.current=context.draft.id;
    vm.runInContext(compiled,context);
    await vm.runInContext('archive()',context);
    assert.equal(notices.some(item=>item.message==='Đã lưu trữ mẫu'),!error);
    assert.equal(notices.some(item=>item.error),Boolean(error));
  }
});
