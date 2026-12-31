import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const src=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function findAll(predicate) {
  const rows=[];function visit(n){if(predicate(n)) rows.push(n);ts.forEachChild(n,visit);}visit(src);return rows;
}
function findOne(predicate) {const rows=findAll(predicate);assert.equal(rows.length,1);return rows[0];}
function compile(node,bindings,name) {
  return Function(...Object.keys(bindings),ts.transpileModule(node.getText(src),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+'\nreturn '+name+';')(...Object.values(bindings));
}
function fn(name,bindings) {return compile(findOne(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name),bindings,name);}
function attr(node,name) {return node.attributes.properties.find(x=>ts.isJsxAttribute(x)&&x.name.getText(src)===name);}
const arrow=findOne(n=>ts.isJsxOpeningElement(n)&&n.tagName.getText(src)==='button'&&attr(n,'aria-label')?.initializer?.text==='Quay lại danh sách sản phẩm');
function request({dirty,saveState='idle',confirmBack=false}) {
  const navigation=[],prompts=[];
  const bindings={dirty,saveState,confirmBack,onBack:()=>navigation.push('back'),setConfirmBack:value=>prompts.push(value)};
  const handler=attr(arrow,'onClick').initializer.expression.getText(src);
  const run=handler==='onBack'?bindings.onBack:fn(handler,bindings);run();
  return {navigation,prompts};
}
test('clean explicit arrow navigates directly once',()=>assert.deepEqual(request({dirty:false}),{navigation:['back'],prompts:[]}));
test('dirty explicit arrow asks before navigating',()=>assert.deepEqual(request({dirty:true,saveState:'dirty'}),{navigation:[],prompts:[true]}));
test('pending explicit Save does not leave or open a second operation',()=>{
  assert.deepEqual(request({dirty:true,saveState:'saving'}),{navigation:[],prompts:[]});
  assert.deepEqual(request({dirty:true,saveState:'dirty',confirmBack:true}),{navigation:[],prompts:[]});
  assert.equal(attr(arrow,'disabled')?.initializer?.expression?.getText(src),"saveState === 'saving'");
});
test('stay closes prompt and returns focus without navigation',()=>{
  const calls=[];
  fn('stayInEditor',{backDialogRef:{current:{close:()=>calls.push('close')}},setConfirmBack:v=>calls.push(v),backButtonRef:{current:{focus:o=>calls.push(o)}}})();
  assert.deepEqual(calls,['close',false,{preventScroll:true}]);
});
test('discard is explicit and cannot act while pending or closed',()=>{
  for(const [confirmBack,saveState,expected] of [[false,'dirty',[]],[true,'saving',[]],[true,'dirty',['close',false,'back']]]){
    const calls=[];fn('discardAndBack',{confirmBack,saveState,backDialogRef:{current:{close:()=>calls.push('close')}},setConfirmBack:v=>calls.push(v),onBack:()=>calls.push('back')})();
    assert.deepEqual(calls,expected);
  }
});
test('native modal has named description, explicit cancel and two scoped actions',()=>{
  const dialog=findOne(n=>ts.isJsxOpeningElement(n)&&n.tagName.getText(src)==='dialog'&&attr(n,'ref')?.initializer?.expression?.getText(src)==='backDialogRef');
  assert.equal(attr(dialog,'role')?.initializer?.text,'dialog');assert.equal(attr(dialog,'aria-modal')?.initializer?.text,'true');
  assert.equal(attr(dialog,'aria-labelledby')?.initializer?.expression?.getText(src),'backTitleId');
  assert.equal(attr(dialog,'aria-describedby')?.initializer?.expression?.getText(src),'backDescriptionId');
  assert.match(attr(dialog,'onCancel').initializer.expression.getText(src),/event\.preventDefault\(\); stayInEditor\(\)/);
  const buttons=findAll(n=>ts.isJsxElement(n)&&n.openingElement.tagName.getText(src)==='button'&&['backStayRef','backDiscardRef'].includes(attr(n.openingElement,'ref')?.initializer?.expression?.getText(src)));
  assert.deepEqual(buttons.map(n=>[n.children.map(c=>c.getText(src)).join('').trim(),attr(n.openingElement,'onClick')?.initializer?.expression?.getText(src)]),[['Tiếp tục chỉnh sửa','stayInEditor'],['Bỏ thay đổi','discardAndBack']]);
});
test('modal opening focuses least destructive action and cleanup closes',()=>{
  const node=findOne(n=>ts.isCallExpression(n)&&n.expression.getText(src)==='useLayoutEffect'&&n.arguments[1]?.getText(src)==='[confirmBack]');
  const call=node.arguments[0];
  for(const confirmBack of [false,true]){
    const calls=[],dialog={open:false,showModal(){calls.push('show');this.open=true},close(){calls.push('close');this.open=false}};
    const effect=Function('confirmBack','backDialogRef','backStayRef','return '+call.getText(src))(confirmBack,{current:dialog},{current:{focus:o=>calls.push(o)}});
    const cleanup=effect();cleanup?.();assert.deepEqual(calls,confirmBack?['show',{preventScroll:true},'close']:[]);
  }
});
test('editor keyboard actions cannot mutate background while prompt is open',()=>{
  const calls=[];
  const handler=fn('onKeyDown',{confirmBack:true,tab:'design',selected:{id:'x',locked:false,x:.2,y:.2},patchLayer:(...a)=>calls.push(['patch',...a]),removeLayer:(...a)=>calls.push(['remove',...a]),undo:()=>calls.push('undo'),redo:()=>calls.push('redo')});
  for(const x of [{key:'z',ctrlKey:true},{key:'z',metaKey:true,shiftKey:true},{key:'Delete'},{key:'ArrowRight'}])handler({target:{tagName:'BUTTON',isContentEditable:false},preventDefault(){calls.push('prevent')},...x});
  assert.deepEqual(calls,[]);
});
test('dialog Tab edge wrap and event isolation',()=>{
  const dialog=findOne(n=>ts.isJsxOpeningElement(n)&&n.tagName.getText(src)==='dialog'&&attr(n,'ref')?.initializer?.expression?.getText(src)==='backDialogRef');
  const srcHandler=attr(dialog,'onKeyDown').initializer.expression.getText(src);
  for(const [key,shift,at,expected] of [
    ['Tab',true,'stay',['stop','prevent','discard']],
    ['Tab',false,'discard',['stop','prevent','stay']],
    ['Tab',false,'stay',['stop']],['Tab',true,'discard',['stop']],
    ['Escape',false,'stay',['stop']],['Delete',false,'stay',['stop']]
  ]){
    const calls=[],stay={focus:()=>calls.push('stay')},discard={focus:()=>calls.push('discard')};
    const handler=Function('document','backStayRef','backDiscardRef','return '+srcHandler)({activeElement:at==='stay'?stay:discard},{current:stay},{current:discard});
    handler({key,shiftKey:shift,stopPropagation:()=>calls.push('stop'),preventDefault:()=>calls.push('prevent')});
    assert.deepEqual(calls,expected);
  }
});
