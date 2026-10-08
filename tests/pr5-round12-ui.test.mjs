import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface} from '../shared/print-layout.mjs';

function source(file) {return ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);}
function find(root, predicate) {let found; function visit(node) {if (!found && predicate(node)) found = node; if (!found) ts.forEachChild(node, visit);} visit(root); assert.ok(found, 'actual component operation exists'); return found;}
function execute(node, ast, bindings) {const compiled = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${compiled}\nreturn action;`)(...Object.values(bindings));}
function named(ast, name) {return find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name);}
function callback(ast, name, bindings) {const declaration = find(ast, node => ts.isVariableDeclaration(node) && node.name.getText(ast) === name); return execute(declaration.initializer.arguments[0], ast, bindings);}
function deferred() {let resolve, reject; const promise = new Promise((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};}
const tick = () => new Promise(resolve => setImmediate(resolve));
const typeAst = source('../src/pages/ProductTypes.tsx');
const customizeAst = source('../src/pages/Customize.tsx');
const editorAst = source('../src/editor/ProductEditor.tsx');

for (const changes of [{zone: [.1,.2,.8,.9]}, {widthMm: 310}, {heightMm: 410}, {dpi: 150}, {kind: 'wrap'}, {views: ['back']}, {safeInsetMm: 9}, {handleGapMm: 8}, {quad: [{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.9},{x:.1,y:.9}]}]) {
  test(`actual surface patch demotes ready for changed ${Object.keys(changes)[0]}`, () => {
    const original = createProductType('tshirt'); original.status = 'ready';
    const surface = original.surfaces[0]; let current = original;
    callback(typeAst, 'patch', {surface, update: change => {current = change(current);}})(changes);
    assert.equal(current.status, 'draft'); assert.equal(original.status, 'ready');
    const expected = {...surface, ...changes};
    if (changes.zone) {delete expected.quad; assert.equal(Object.hasOwn(current.surfaces[0], 'quad'), false);}
    assert.deepEqual(current.surfaces[0], expected);
  });
}
test('unchanged geometry and a surface name edit keep ready, and edits never promote draft/archived', () => {
  for (const status of ['ready', 'draft', 'archived']) {
    let current = createProductType('tshirt'); current.status = status;
    const surface = current.surfaces[0];
    const patch = callback(typeAst, 'patch', {surface, update: change => {current = change(current);}});
    patch({widthMm: surface.widthMm, views: [...surface.views]}); assert.equal(current.status, status);
    patch({name: 'Renamed surface'}); assert.equal(current.status, status);
    if (status !== 'ready') {patch({widthMm: 99}); assert.equal(current.status, status);}
  }
});

test('actual surface addition and deletion demote ready only for successful geometry mutations', () => {
  for (const status of ['ready','draft','archived']) {
    const initial = createProductType('tshirt'); initial.status = status;
    const removed = initial.surfaces[1], retained = initial.surfaces[0];
    initial.sizes.forEach(size => {size.surfaceOverrides = {[removed.id]: {widthMm:100}, [retained.id]: {heightMm:200}};});
    let current = initial;
    const update = change => {current = change(current);};
    execute(named(typeAst,'removeSurface'),typeAst,{draft:initial,surface:removed,update,setSelectedId(){}})();
    assert.equal(current.status,status === 'ready' ? 'draft' : status);
    assert.equal(current.surfaces.length,1);
    current.sizes.forEach(size => assert.deepEqual(size.surfaceOverrides,{[retained.id]:{heightMm:200}}));
    assert.equal(initial.status,status); assert.equal(initial.surfaces.length,2);
    current.status = status;
    const withoutBack = current;
    const add = execute(named(typeAst,'addSurface'),typeAst,{draft:withoutBack,backSupported:true,backNotice:'Unsupported',notify(){},uid:()=> 'added-back',defaultPrintZone:()=>[.1,.1,.9,.9],update,setSelectedId(){}});
    add(); assert.equal(current.status,status === 'ready' ? 'draft' : status); assert.equal(current.surfaces.length,2);
    assert.deepEqual(current.surfaces[1].views,['back']);
    current.status = status; const complete = current;
    execute(named(typeAst,'addSurface'),typeAst,{draft:complete,backSupported:true,backNotice:'Unsupported',notify(){},uid:()=> 'added-front',defaultPrintZone:()=>[.1,.1,.9,.9],update,setSelectedId(){}})();
    assert.equal(current.surfaces.length,3,'multi-panel catalog can add another front panel');
    assert.equal(current.status,status === 'ready' ? 'draft' : status);
    current = complete;
    execute(named(typeAst,'addSurface'),typeAst,{draft:createProductType('calendar'),notify(){}})();
    execute(named(typeAst,'removeSurface'),typeAst,{draft:complete,surface:{id:'missing'},update,setSelectedId(){}})();
    assert.equal(current,complete,'a missing surface is a no-op'); assert.equal(current.status,status);
    current = withoutBack;
    execute(named(typeAst,'removeSurface'),typeAst,{draft:complete,surface:removed,update,setSelectedId(){}})();
    assert.equal(current,withoutBack,'the final surface cannot be removed'); assert.equal(current.status,status);
  }
});

for (const operation of ['save', 'attachToShopify']) {
  test(`actual Customize ${operation} locks every slot mutation across delayed save and publication`, async () => {
    const slot = {id:'slot',type:'text',label:'Original',required:true,x:.2,y:.3,width:.5,height:.1};
    const product = {id:'p',revision:1,status:'synced',slots:[slot]}; let current = product, published = null;
    const busyRef = {current:false}, saved = deferred(), attached = deferred(), calls = [], busy = [];
    const preview = execute(named(customizeAst,'customizationArtwork'),customizeAst,{constrainSurfacePlacement,layersForColor,layersFromLayout,resolveLayoutArtwork,resolvePrintSurface})(product);
    const bindings = {product, preview, slots:product.slots, slot, busyRef, storeId:'store', newId:()=> 'new-slot', setSlotId() {},
      setDraft: change => {current = typeof change === 'function' ? change(current) : change;}, setPublished: value => {published = value;}, setBusy: value => busy.push(value),
      saveRecord: async (collection, payload) => {calls.push(['save', structuredClone(payload)]); return saved.promise;},
      api: async (...args) => {calls.push(['publish', ...args]); return attached.promise;}, studio:{refresh:async()=>{},notify() {}},
    };
    const action = execute(named(customizeAst, operation), customizeAst, bindings);
    const edits = () => {execute(named(customizeAst,'updateSlot'), customizeAst, bindings)({label:'New label'}); execute(named(customizeAst,'addSlot'), customizeAst, bindings)('text'); execute(named(customizeAst,'removeSlot'), customizeAst, bindings)(slot);};
    const run = operation === 'save' ? action(true) : action();
    assert.equal(busyRef.current, true); edits(); assert.equal(current, product);
    saved.resolve({...calls[0][1],revision:2}); await tick();
    assert.equal(calls.length,2); edits(); assert.equal(current.slots[0].label,'Original');
    attached.resolve({url:'https://example.test/preview',mode:'remote'}); await run;
    assert.equal(published.url,'https://example.test/preview'); assert.equal(busyRef.current,false); assert.deepEqual(busy,[true,false]);
    assert.deepEqual(calls[0][1].slots,current.slots);
    edits(); assert.equal(current.slots.length,0, 'editing resumes only after publication completes'); assert.equal(published,null);
  });
}
test('all visible slot editing controls have an actual busy disabled expression', () => {
  let controls = 0;
  function visit(node) {
    if (ts.isJsxAttribute(node) && ['onClick','onChange'].includes(node.name.getText(customizeAst)) && /(?:updateSlot|addSlot|removeSlot)\(/.test(node.initializer?.getText(customizeAst) ?? '')) {
      const disabled = node.parent.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(customizeAst) === 'disabled');
      assert.ok(disabled); assert.equal(execute(disabled.initializer.expression, customizeAst, {busy:true}),true); controls++;
    }
    ts.forEachChild(node,visit);
  }
  visit(customizeAst); assert.ok(controls >= 10);
});

for (const kind of ['description','layer','variant']) {
  test(`editor save preserves later ${kind} edits and rebases the next save revision`, async () => {
    const product = createCatalogProduct(createProductType('tshirt'), {id:'d',title:'D',imageUrl:'/photo'}, {id:'p'});
    product.revision=1; let current=structuredClone(product), dirty=true, state='', conflict=false;
    const generation={current:0}, revision={current:1}, latestProductRef={current:product}, pending=deferred(); const sent=[];
    const bindings = {draft:current, localEditGenerationRef:generation, sourceRevisionRef:revision, latestProductRef,
      sanitizeProduct:value=>structuredClone(value), setDraft:change=>{current=typeof change==='function'?change(current):change;}, setDirty:value=>{dirty=value;}, setSaveState:value=>{state=value;}, setExternalConflict:value=>{conflict=value;}, setBusy() {},setMessage() {},onNotify() {},
      onSave:async value=>{sent.push(structuredClone(value));return pending.promise;}};
    const saving=execute(named(editorAst,'handleSave'),editorAst,bindings)();
    const newer=structuredClone(current);
    if(kind==='description') newer.description='New description';
    if(kind==='layer') newer.catalog.layouts[0].layers=[{id:'new-image',type:'image',src:'/new-photo',visible:true,locked:false,name:'New',x:.1,y:.1,width:.5,height:.5,rotation:0}];
    if(kind==='variant') newer.catalog.variants[0].price=88;
    callback(editorAst,'applyDraft',{localEditGenerationRef:generation,pushHistory(){},setDraft:bindings.setDraft,setDirty:bindings.setDirty,setMessage(){}})(newer,true);
    pending.resolve({...product,revision:2}); await saving;
    assert.deepEqual(current,{...newer,revision:2}); assert.equal(dirty,true); assert.equal(state,'dirty'); assert.equal(revision.current,2); assert.equal(conflict,false);
    const nextBindings={...bindings,draft:current,onSave:async value=>{sent.push(structuredClone(value));return {...value,revision:3};}};
    await execute(named(editorAst,'handleSave'),editorAst,nextBindings)();
    assert.equal(sent[1].revision,2); assert.deepEqual(sent[1],{...newer,revision:2}); assert.equal(current.revision,3); assert.equal(dirty,false); assert.equal(state,'saved');
  });
}
test('save failure preserves newer dirty state and a newer external revision remains a conflict', async () => {
  let current={id:'p',revision:1,description:'Local'}, dirty=true, conflict=true;
  const generation={current:0}, revision={current:1}, latestProductRef={current:{id:'p',revision:5}};
  const bindings={draft:current,localEditGenerationRef:generation,sourceRevisionRef:revision,latestProductRef,sanitizeProduct:value=>value,setDraft:change=>{current=typeof change==='function'?change(current):change;},setDirty:value=>{dirty=value;},setExternalConflict:value=>{conflict=value;},setBusy(){},setSaveState(){},setMessage(){},onNotify(){},onSave:async()=>{throw new Error('CAS conflict');}};
  await execute(named(editorAst,'handleSave'),editorAst,bindings)(); assert.equal(dirty,true); assert.equal(conflict,true); assert.equal(revision.current,1);
  await execute(named(editorAst,'handleSave'),editorAst,{...bindings,onSave:async()=>({...current,revision:2})})(); assert.equal(conflict,true); assert.equal(revision.current,2);
});

const ordersAst = source('../src/pages/Connections.tsx');
for (const reason of ['snapshot_binding_missing','snapshot_store_mismatch','snapshot_product_mismatch','snapshot_variant_mismatch','order_identity_missing','snapshot_not_found','snapshot_resolution_failed']) {
  test(`order preview fails closed for ${reason} while retaining raw order attributes`, async () => {
    const item={customAttributes:[{key:'_pod_customization_token',value:'copied-token'}],customizationReviewReason:reason};
    const before=structuredClone(item), calls=[];
    const load=execute(named(ordersAst,'load'),ordersAst,{items:[item],api:async(...args)=>{calls.push(args);},setLoading(){},setSnapshots(){},setErrors(){}});
    await load('copied-token'); assert.deepEqual(calls,[]); assert.deepEqual(item,before);
    const token=find(ordersAst,node=>ts.isVariableDeclaration(node)&&node.name.getText(ordersAst)==='token'&&node.initializer?.getText(ordersAst).includes('customizationSnapshotId'));
    assert.equal(execute(token.initializer,ordersAst,{item,rawToken:'copied-token'}),undefined);
    const label=execute(named(ordersAst,'customizationReviewLabel'),ordersAst,{})(reason);
    assert.notEqual(label,reason); assert.ok(label.length>20);
  });
}
test('legitimate recorded snapshot association still opens preview and unbound raw token cannot load', async () => {
  const calls=[], snapshots=[];
  const load=execute(named(ordersAst,'load'),ordersAst,{items:[{customizationSnapshotId:'snapshot-uuid',customAttributes:[{key:'_pod_customization_token',value:'bound-token'}]}],api:async(...args)=>{calls.push(args);return {previewUrl:'/approved-preview'};},setLoading(){},setSnapshots:change=>snapshots.push(change({})),setErrors(){}});
  await load('copied-token'); await load('snapshot-uuid'); assert.deepEqual(calls,[]);
  const token = find(ordersAst,node=>ts.isVariableDeclaration(node)&&node.name.getText(ordersAst)==='token'&&node.initializer?.getText(ordersAst).includes('customizationSnapshotId'));
  assert.equal(execute(token.initializer,ordersAst,{item:{customizationSnapshotId:'snapshot-uuid'},rawToken:'bound-token'}),'bound-token');
  await load('bound-token'); assert.equal(calls.length,1); assert.equal(calls[0][0],'/api/customize/snapshots/bound-token'); assert.equal(snapshots[0]['bound-token'].previewUrl,'/approved-preview');
});
