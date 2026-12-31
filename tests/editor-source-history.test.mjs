import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exact source callbacks in controlled state; real App/React keyboard and
// controlled-save ordering are independently exercised by the Chromium fixture.
const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(predicate) {
  const rows=[];
  function visit(node){if(predicate(node))rows.push(node);ts.forEachChild(node,visit);}
  visit(source);assert.equal(rows.length,1);return rows[0];
}
const effect=find(n=>ts.isCallExpression(n)&&n.expression.getText(source)==='useEffect'&&n.arguments[0]?.getText(source).includes('if (product.id !== draft.id || product.revision === sourceRevisionRef.current) return;')).arguments[0].getText(source);
const reload=find(n=>ts.isJsxAttribute(n)&&n.name.getText(source)==='onClick'&&n.initializer&&ts.isJsxExpression(n.initializer)&&n.initializer.expression?.getText(source).includes('setDraft(sanitizeProduct(product));')&&n.initializer.expression.getText(source).includes('setDirty(false)')).initializer.expression.getText(source);
const save=find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='handleSave').getText(source);
function compile(text,bindings,declaration=false) {
  const input=declaration?text:'const result='+text+';';
  const code=ts.transpileModule(input,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings),code+'\nreturn '+(declaration?'handleSave':'result')+';')(...Object.values(bindings));
}
const older={id:'p',revision:1,kind:'poster',title:'A',artworkUrl:'/a.png',price:19};
const local={...older,title:'A edit'};
const next={...older,revision:2,title:'B',artworkUrl:'/b.png',price:47.25};
function harness({dirty=false}={}) {
  let draft=local,past=[older],future=[{...local,title:'A redo'}],conflict=false,busy=false,undoDelete={layer:{id:'deleted'},index:0,owner:'local'},saveState='idle',message='',onSaveCalls=[],notices=[];
  const histories={past,future,undoDelete},writes={past:0,future:0,draft:0,dirty:0,conflict:0,undoDelete:0};
  const sourceRevisionRef={current:1},uploadSourceEpochRef={current:4},localEditGenerationRef={current:5},latestProductRef={current:older};
  let resolve;
  const setter=(key,fn)=>value=>{writes[key]++;fn(value);};
  const common={sourceRevisionRef,uploadSourceEpochRef,localEditGenerationRef,latestProductRef,sanitizeProduct:p=>({...p}),
    setDraft:setter('draft',value=>{draft=typeof value==='function'?value(draft):value;}),
    setPast:setter('past',value=>{past=value;}),setFuture:setter('future',value=>{future=value;}),
    setUndoDelete:setter('undoDelete',value=>{undoDelete=value;}),
    setDirty:setter('dirty',value=>{dirty=value;}),setExternalConflict:setter('conflict',value=>{conflict=value;})};
  const adopt=product=>compile(effect,{...common,product,draft,dirty})();
  const discard=product=>compile(reload,{...common,product})();
  const persist=()=>compile(save,{...common,draft,setBusy:v=>{busy=v;},setSaveState:v=>{saveState=v;},setMessage:v=>{message=v;},
    assertCalendarRasterBudget(){throw Error('Unexpected calendar path');},
    onSave:p=>{onSaveCalls.push(p);return new Promise(r=>{resolve=r;});},
    onNotify:(m,o)=>notices.push([m,o])},true)();
  return {adopt,discard,persist,respond:p=>resolve(p),latestProductRef,sourceRevisionRef,uploadSourceEpochRef,localEditGenerationRef,histories,writes,
    get state(){return {draft,past,future,dirty,conflict,busy,undoDelete,saveState,message,onSaveCalls,notices};}};
}
function preserved(h) {
  assert.equal(h.state.past,h.histories.past);assert.equal(h.state.future,h.histories.future);
  assert.equal(h.writes.past,0);assert.equal(h.writes.future,0);assert.equal(h.localEditGenerationRef.current,5);
  assert.equal(h.state.undoDelete,h.histories.undoDelete);assert.equal(h.writes.undoDelete,0);assert.equal(h.uploadSourceEpochRef.current,4);
}
function cleared(h,product) {
  assert.deepEqual(h.state.draft,product);assert.equal(h.sourceRevisionRef.current,product.revision);
  assert.deepEqual(h.state.past,[]);assert.deepEqual(h.state.future,[]);
  assert.equal(h.writes.past,1);assert.equal(h.writes.future,1);assert.equal(h.localEditGenerationRef.current,5);
  assert.equal(h.state.undoDelete,null);assert.equal(h.writes.undoDelete,1);assert.equal(h.uploadSourceEpochRef.current,5);
  assert.equal(h.state.dirty,false);assert.equal(h.state.conflict,false);assert.equal(h.state.onSaveCalls.length,0);
}
test('accepting different same-ID source into clean editor clears both whole-product stacks',()=>{
  const h=harness();h.adopt(next);cleared(h,next);
  assert.equal(h.writes.dirty,0);assert.equal(h.writes.draft,1);
});
test('dirty external notification preserves local draft, source stamp and useful history',()=>{
  const h=harness({dirty:true});h.adopt(next);preserved(h);
  assert.equal(h.state.draft,local);assert.equal(h.sourceRevisionRef.current,1);assert.equal(h.state.dirty,true);
  assert.equal(h.state.conflict,true);assert.equal(h.writes.draft,0);assert.equal(h.writes.dirty,0);
});
test('matching revision readback leaves history untouched in clean and dirty editors',()=>{
  for(const dirty of [false,true]){
    const h=harness({dirty});h.adopt({...older});preserved(h);
    assert.equal(h.state.draft,local);assert.equal(h.writes.draft,0);assert.equal(h.writes.conflict,0);assert.equal(h.state.dirty,dirty);
  }
});
test('same-ID effect does not take ownership of another product ID',()=>{
  const h=harness();h.adopt({...next,id:'other'});preserved(h);
  assert.equal(h.state.draft,local);assert.equal(h.writes.draft,0);assert.equal(h.sourceRevisionRef.current,1);
});
test('explicit discard accepts the newer source and invalidates old Undo and Redo',()=>{
  const h=harness({dirty:true});h.adopt(next);preserved(h);h.discard(next);cleared(h,next);
  assert.equal(h.writes.dirty,1);assert.equal(h.writes.draft,1);
});
test('matching own Save response/early and later prop do not clear local history',async()=>{
  const h=harness({dirty:true});const ack={...local,revision:2};
  const pending=h.persist();assert.equal(h.state.busy,true);assert.deepEqual(h.state.onSaveCalls,[local]);preserved(h);
  h.latestProductRef.current=ack;h.adopt(ack);assert.equal(h.state.conflict,true);preserved(h);
  h.respond(ack);await pending;assert.deepEqual(h.state.draft,ack);assert.equal(h.sourceRevisionRef.current,2);
  assert.equal(h.state.dirty,false);assert.equal(h.state.conflict,false);assert.equal(h.state.busy,false);assert.equal(h.state.saveState,'saved');preserved(h);
  h.adopt({...ack});preserved(h);assert.equal(h.state.onSaveCalls.length,1);assert.deepEqual(h.state.notices,[]);
});
