import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
function source(file) {return ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);}
function find(ast, predicate) {let result; function visit(node) {if (!result && predicate(node)) result = node; if (!result) ts.forEachChild(node, visit);} visit(ast); assert.ok(result, 'actual callback exists'); return result;}
function execute(node, ast, bindings) {const code = ts.transpileModule(`const action = ${node.getText(ast)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText; return Function(...Object.keys(bindings), `${code}; return action;`)(...Object.values(bindings));}
function named(ast, name, bindings) {return execute(find(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name), ast, bindings);}
function deferred() {let resolve, reject; const promise = new Promise((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};}
const tick = () => new Promise(resolve => setImmediate(resolve));
const typeAst = source('../src/pages/ProductTypes.tsx'), customizeAst = source('../src/pages/Customize.tsx');

test('actual Customize store selector respects synchronous busy guard before render', () => {
  const select = find(customizeAst, node => ts.isJsxOpeningElement(node) && node.tagName.getText(customizeAst) === 'select' && node.attributes.properties.some(attr => attr.name?.getText(customizeAst) === 'value' && attr.initializer?.expression?.getText(customizeAst) === 'storeId'));
  const handler = select.attributes.properties.find(attr => attr.name?.getText(customizeAst) === 'onChange');
  const disabled = select.attributes.properties.find(attr => attr.name?.getText(customizeAst) === 'disabled');
  const busyRef = {current:true}; let storeId = 'old';
  const change = execute(handler.initializer.expression, customizeAst, {busyRef, setStoreId:value => {storeId = value;}});
  change({target:{value:'new'}}); assert.equal(storeId, 'old');
  assert.equal(execute(disabled.initializer.expression, customizeAst, {busy:true,state:{stores:[{id:'old'}]}}), true);
  busyRef.current = false; change({target:{value:'new'}}); assert.equal(storeId, 'new');
});

function harness() {
  let draft = {id:'type',title:'Submitted',status:'ready',revision:3}, baseRevision = 3, dirty = true, saving = false;
  const generationRef = {current:0}, savingRef = {current:false}, activeTypeRef = {current:'type'};
  const submitted = deferred(), refresh = deferred(), writes = [], uses = [];
  const studio = {refresh:async()=>refresh.promise,notify(){}};
  function bindings() {return {draft,baseRevision,dirty,saving,generationRef,savingRef,activeTypeRef,clone:structuredClone,
    setDraft:value => {draft = typeof value === 'function' ? value(draft) : value;}, setBaseRevision:value => {baseRevision=value;}, setDirty:value => {dirty=value;}, setSaving:value=>{saving=value;}, setConflict(){},studio,
    saveRecord:async(collection,payload)=>{writes.push(structuredClone(payload));return writes.length === 1 ? submitted.promise : {...payload,revision:payload.revision+1};},onUse:id=>uses.push(id)};}
  function save() {return named(typeAst,'save',bindings());}
  const updateCall = find(typeAst, node=>ts.isVariableDeclaration(node)&&node.name.getText(typeAst)==='update');
  const update = execute(updateCall.initializer.arguments[0],typeAst,bindings());
  return {submitted,refresh,writes,uses,save,update,get draft(){return draft;},get dirty(){return dirty;},get baseRevision(){return baseRevision;},get saving(){return saving;},bindings,
    use(){return named(typeAst,'useTemplate',{...bindings(),save:save()})();},clean(){dirty=false;}};
}

test('type save retains late edits and rebases revision without clearing dirty', async () => {
  const h=harness(), pending=h.save()();
  h.update(current=>({...current,title:'Late edit',status:'draft'}));
  h.submitted.resolve({id:'type',title:'Submitted',status:'ready',revision:4}); await tick();
  h.refresh.resolve(); await pending;
  assert.equal(h.draft.title,'Late edit'); assert.equal(h.draft.status,'draft');
  assert.equal(h.draft.revision,4); assert.equal(h.baseRevision,4); assert.equal(h.dirty,true);
  const second=h.save()(); await second;
  assert.equal(h.writes[1].revision,4); assert.equal(h.writes[1].title,'Late edit');
});

test('clean ready type navigates without an extra write or revision', async () => {
  const h=harness(); h.clean(); h.submitted.resolve({...h.draft,revision:4});h.refresh.resolve();
  await h.use(); assert.equal(h.writes.length,0);assert.deepEqual(h.uses,['type']);
});


test('dirty ready type waits for successful save and refresh before use', async () => {
  const h=harness(), pending=h.use();
  assert.equal(h.writes.length,1); assert.deepEqual(h.uses,[]);
  h.submitted.resolve({...h.draft,revision:4}); await tick();
  assert.equal(h.dirty,true); assert.deepEqual(h.uses,[], 'refresh still pending');
  h.refresh.resolve(); await pending;
  assert.equal(h.dirty,false); assert.deepEqual(h.uses,['type']);
});

for (const phase of ['save','refresh']) test(`late type edits during ${phase} prevent stale ready navigation`, async () => {
  const h=harness(), pending=h.use();
  if (phase === 'refresh') {h.submitted.resolve({...h.draft,revision:4}); await tick();}
  h.update(current=>({...current,title:'Late draft',status:'draft'}));
  if (phase === 'save') h.submitted.resolve({id:'type',title:'Submitted',status:'ready',revision:4});
  h.refresh.resolve(); await pending;
  assert.deepEqual(h.uses,[]); assert.equal(h.dirty,true); assert.equal(h.draft.title,'Late draft');
  assert.equal(h.draft.status,'draft'); assert.equal(h.draft.revision,4);
});

test('save synchronous guard rejects duplicate calls and refresh failure preserves dirty draft', async () => {
  const h=harness(), save=h.save(), pending=save();
  assert.equal(await save(),false); assert.equal(h.writes.length,1);
  h.submitted.resolve({...h.draft,revision:4}); await tick();
  h.refresh.reject(new Error('Fixture refresh failed'));
  assert.equal(await pending,false); assert.equal(h.dirty,true); assert.equal(h.baseRevision,4);
  assert.equal(h.saving,false); assert.equal(h.draft.title,'Submitted');
});
