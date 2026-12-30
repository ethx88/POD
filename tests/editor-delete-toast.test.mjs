import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exact ProductEditor callbacks, not a substitute implementation. Trusted React
// controls and accepted-source/local mock-save state are separate integration checks.
const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(predicate) {
  const all=[];function visit(node){if(predicate(node))all.push(node);ts.forEachChild(node,visit);}
  visit(source);assert.ok(all.length<=1);return all[0];
}
function compile(text,bindings,result='result') {
  const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings),js+'\nreturn '+result+';')(...Object.values(bindings));
}
function callback(name,bindings) {
  const node=find(n=>ts.isVariableDeclaration(n)&&n.name.getText(source)===name&&ts.isCallExpression(n.initializer));
  assert.ok(node);return compile('const result='+node.initializer.arguments[0].getText(source)+';',bindings);
}
function helper(name) {
  const node=find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);
  return node?compile(node.getText(source),{},name):null;
}
const owner=helper('deleteToastOwner'),eligible=helper('eligibleDeleteToast');
const product={id:'p',revision:1,kind:'tshirt',catalog:{}},surface={id:'front'},back={id:'back'};
const frontOwner=JSON.stringify(['p','tshirt','surface','front']);
const a={id:'a',name:'A'},b={id:'b',name:'B'},c={id:'c',name:'C'};
const token={layer:b,index:1,owner:frontOwner};
function activeFor(t,k,layers) {return eligible?eligible(t,k,layers):t;}
function restore({key=frontOwner,layers=[a,c],toast=token}={}) {
  const writes=[],selection=[],toasts=[];
  callback('restoreLayer',{undoDelete:toast,activeUndoDelete:activeFor(toast,key,layers),layers,writeLayers:next=>writes.push(next),setSelectedId:id=>selection.push(id),setUndoDelete:t=>toasts.push(t)})();
  return {writes,selection,toasts};
}
test('quick restore keeps exact order, identity and one layer-list write',()=>{
  const x=restore();assert.deepEqual(x,{writes:[[a,b,c]],selection:['b'],toasts:[null]});
  assert.equal(x.writes[0][1],b);
});
test('quick restore rejects another physical print surface',()=>{
  assert.deepEqual(restore({key:JSON.stringify(['p','tshirt','surface','back'])}),{writes:[],selection:[],toasts:[]});
});
test('quick restore rejects a layer ID already in the current list',()=>{
  assert.deepEqual(restore({layers:[a,b,c]}),{writes:[],selection:[],toasts:[]});
});
test('owner separates products, physical surfaces and legacy side, not wrap view or own revision',()=>{
  assert.ok(owner&&eligible);
  assert.equal(owner(product,surface,'front'),frontOwner);
  assert.notEqual(owner(product,back,'back'),frontOwner);
  assert.notEqual(owner({...product,id:'other'},surface,'front'),frontOwner);
  assert.notEqual(owner({...product,kind:'poster'},surface,'front'),frontOwner);
  assert.equal(owner({...product,revision:2},surface,'front'),frontOwner);
  const mug={...product,kind:'mug'},wrap={id:'wrap'};
  assert.equal(owner(mug,wrap,'front'),owner(mug,wrap,'back'));
  const legacy={...product,catalog:undefined};
  assert.notEqual(owner(legacy,undefined,'front'),owner(legacy,undefined,'back'));
  assert.notEqual(owner(legacy,undefined,'front'),frontOwner);
  assert.equal(owner(product,undefined,'front'),null);
  assert.equal(eligible(token,frontOwner,[a,c]),token);assert.equal(eligible(token,null,[a,c]),null);
  assert.equal(eligible(null,frontOwner,[a,c]),null);
  assert.equal(eligible(token,frontOwner,[a,{...b},c]),null);
});
test('actual delete records current owner, index and unchanged seven second timer',()=>{
  const writes=[],selected=[],toasts=[],clears=[],timers=[],undoTimerRef={current:123};
  callback('removeLayer',{layers:[a,b,c],selectedId:'b',deleteOwner:frontOwner,writeLayers:l=>writes.push(l),setSelectedId:v=>selected.push(v),setUndoDelete:t=>toasts.push(t),undoTimerRef,
    window:{clearTimeout:v=>clears.push(v),setTimeout:(fn,ms)=>{timers.push([fn,ms]);return 456;}}})('b');
  assert.deepEqual(writes,[[a,c]]);assert.deepEqual(selected,['']);assert.deepEqual(toasts,[token]);assert.deepEqual(clears,[123]);assert.equal(timers.length,1);assert.equal(timers[0][1],7000);assert.equal(undoTimerRef.current,456);
  timers[0][0]();assert.deepEqual(toasts,[token,null]);
});
function replay(name,empty=false){
  const previous={id:'p',revision:1,title:'before'},draft={id:'p',revision:1,title:'now'},next={id:'p',revision:1,title:'next'};
  let past=name==='undo'&&!empty?[previous]:[],future=name==='redo'&&!empty?[next]:[],current=draft,dirty=false;
  const toasts=[],localEditGenerationRef={current:0};
  callback(name,{past,future,draft,localEditGenerationRef,sourceRevisionRef:{current:1},setPast:f=>{past=f(past);},setFuture:f=>{future=f(future);},setDraft:p=>{current=p;},setDirty:v=>{dirty=v;},setUndoDelete:t=>toasts.push(t)})();
  return {past,future,current,dirty,toasts,generation:localEditGenerationRef.current,draft,previous,next};
}
test('successful toolbar or keyboard history replay retires quick toast',()=>{
  for(const name of ['undo','redo']){
    const x=replay(name);assert.deepEqual(x.toasts,[null]);assert.equal(x.generation,1);assert.equal(x.dirty,true);
    assert.deepEqual(x.current,name==='undo'?x.previous:x.next);
    assert.deepEqual(x.past,name==='undo'?[]:[x.draft]);assert.deepEqual(x.future,name==='undo'?[x.draft]:[]);
  }
});
test('empty history replay remains a no-op and does not retire quick toast',()=>{
  for(const name of ['undo','redo']){
    const x=replay(name,true);assert.deepEqual(x.toasts,[]);assert.equal(x.generation,0);assert.equal(x.dirty,false);assert.equal(x.current,x.draft);assert.deepEqual(x.past,[]);assert.deepEqual(x.future,[]);
  }
});
