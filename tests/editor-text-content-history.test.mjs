import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const find=(root,predicate)=>{const out=[];function visit(n){if(predicate(n))out.push(n);ts.forEachChild(n,visit);}visit(root);return out;};
const one=(xs,name)=>{assert.equal(xs.length,1,name);return xs[0];};
const decl=(n)=>one(find(source,x=>ts.isFunctionDeclaration(x)&&x.name?.text===n),n);
const jsx=(root,tag)=>one(find(root,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(source)===tag),tag);
const attr=(n,k)=>n.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(source)===k)?.initializer?.expression?.getText(source);
const textarea=jsx(decl('TextProperties'),'textarea');
const panel=jsx(decl('ProductEditor'),'PropertiesPanel');
const funcs=find(decl('ProductEditor'),n=>ts.isFunctionDeclaration(n)&&n.name?.text==='patchTextContent');
assert.ok(funcs.length<=1);
const js=funcs[0]?ts.transpileModule(funcs[0].getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText:'';
function harness(){
 // Evaluate the genuine old/new JSX content handler and (candidate only) its exact parent callback,
 // with a synchronous accepting/rejecting patch spy and observed generation, not a replacement algorithm.
 return Function(`
 let selected={id:'a',type:'text',text:'old',name:'old',locked:false}, textHistoryOwner='owner-a', refuse=false;
 const localEditGenerationRef={current:0}, textHistorySessionRef={current:null}, calls=[];
 function patchLayer(id,patch,history){
   calls.push({id,patch,history});
   if(!selected || selected.locked || refuse) return;
   selected={...selected,...patch};localEditGenerationRef.current++;
 }
 function onPatch(patch,history){if(selected)patchLayer(selected.id,patch,history)}
 ${js}
 const onTextContentChange=typeof patchTextContent==='function'?patchTextContent:undefined;
 const onTextBoundary=${attr(panel,'onTextBoundary')??'(()=>{})'};
 const change=${attr(textarea,'onChange')};
 const focus=${attr(textarea,'onFocus')??'(()=>{})'},blur=${attr(textarea,'onBlur')??'(()=>{})'};
 return {calls,session:textHistorySessionRef,generation:localEditGenerationRef,change(value){change({target:{value},currentTarget:{value}})},focus,blur,
  choose(id,owner){selected={id,type:'text',text:'new',name:'new',locked:false};textHistoryOwner=owner},owner(value){textHistoryOwner=value},
  lock(){selected={...selected,locked:true}},reject(v){refuse=v},mutate(){localEditGenerationRef.current++}};
 `)();
}
test('first accepted content input records history, later same-session inputs do not',()=>{
 const h=harness();h.focus();h.change('old a');h.change('old ab');assert.deepEqual(h.calls.map(c=>c.history),[true,false]);
 assert.deepEqual(h.calls.map(c=>c.patch),[{text:'old a',name:'old a'},{text:'old ab',name:'old ab'}]);assert.equal(h.generation.current,2);
});
test('new focus session records separately after native blur',()=>{
 const h=harness();h.focus();h.change('one');h.blur();h.focus();h.change('two');h.change('three');
 assert.deepEqual(h.calls.map(c=>c.history),[true,true,false]);
});
test('owner or intervening accepted generation ends grouping',()=>{
 const h=harness();h.focus();h.change('one');h.choose('b','owner-b');h.change('two');h.mutate();h.change('three');h.change('four');
 assert.deepEqual(h.calls.map(c=>[c.id,c.history]),[['a',true],['b',true],['b',true],['b',false]]);
});
test('rejected patch never consumes first accepted history and no-op or lock never patches',()=>{
 const h=harness();h.focus();h.change('old');assert.equal(h.calls.length,0);
 h.reject(true);h.change('fail');assert.equal(h.generation.current,0);assert.equal(h.session.current,null);
 h.reject(false);h.change('ok');assert.deepEqual(h.calls.map(c=>c.history),[true,true]);h.owner(null);h.change('unowned');assert.equal(h.calls.length,2);h.owner('owner-a');h.lock();h.change('locked');assert.equal(h.calls.length,2);
});
test('original text and first-line 28-character name mapping are preserved',()=>{
 const h=harness();h.change('123456789012345678901234567890123\nnext');h.change('\nsecond');
 assert.deepEqual(h.calls.map(c=>c.patch),[{text:'123456789012345678901234567890123\nnext',name:'1234567890123456789012345678'},{text:'\nsecond',name:'Dòng chữ'}]);
});
test('native textarea keyboard stays exempt from editor global history and tracking control stays unchanged',()=>{
 const onKey=decl('onKeyDown').getText(source);assert.ok(onKey.includes('/^(INPUT|TEXTAREA|SELECT)$/'));assert.ok(onKey.indexOf('target.isContentEditable')<onKey.indexOf("event.key.toLowerCase() === 'z'"));
 assert.equal(attr(textarea,'onKeyDown'),undefined);assert.match(decl('TextProperties').getText(source),/<RangeField label="Giãn chữ" value=\{layer\.tracking\} min=\{-5\} max=\{40\} onChange=\{\(value\) => onPatch\(\{tracking: value\}, false\)\} \/>/);
});
test('content owner lifecycle tracks physical surface, variant, selected layer and accepted source (not typing generation)',()=>{
 const p=decl('ProductEditor').getText(source);assert.match(p,/const textHistoryOwner = tab === 'design' && selected\?\.type === 'text' && !selected\.locked && deleteOwner !== null/);assert.match(p,/JSON\.stringify\(\[deleteOwner, catalog\?\.selectedColorId \?\? null, catalog\?\.selectedSizeId \?\? null, selected\.id, uploadSourceEpochRef\.current\]\)/);
 assert.match(p,/useLayoutEffect\(\(\) => \{\s*textHistorySessionRef\.current = null;\s*return \(\) => \{ textHistorySessionRef\.current = null; \};\s*\}, \[textHistoryOwner\]\);/);
 assert.equal(attr(textarea,'onFocus'),'onTextBoundary');assert.equal(attr(textarea,'onBlur'),'onTextBoundary');assert.equal(attr(textarea,'key'),undefined);
});
