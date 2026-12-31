import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(root,predicate){const nodes=[];function visit(n){if(predicate(n))nodes.push(n);ts.forEachChild(n,visit);}visit(root);return nodes;}
function one(nodes,label){assert.equal(nodes.length,1,label);return nodes[0];}
const layer=one(find(source,n=>ts.isFunctionExpression(n)&&n.name?.text==='LayerBox'),'LayerBox');
const props=one(find(source,n=>ts.isFunctionDeclaration(n)&&n.name?.text==='PropertiesPanel'),'PropertiesPanel');
function opening(root,fragment){return one(find(root,n=>(ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n))&&n.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText(source)==='className'&&a.initializer?.getText(source).includes(fragment))),fragment);}
function attrs(node){return Object.fromEntries(node.attributes.properties.map(a=>[a.name.getText(source),a.initializer?.getText(source)]));}
const resize=opening(layer,'pod-layer-handle'),rotate=opening(layer,'pod-layer-rotate');
function pointerOnly(node,keys){assert.equal(node.tagName.getText(source),'span');const a=attrs(node);assert.deepEqual(Object.keys(a).sort(),keys.sort());assert.equal(a['aria-hidden'],'"true"');}

test('resize grips are plain hidden pointer spans, not native keyboard buttons',()=>{
  pointerOnly(resize,['key','className','style','aria-hidden','onPointerDown']);
  assert.equal(attrs(resize).style,'{{cursor: HANDLE_CURSOR[handle]}}');
});
test('rotation grip is a plain hidden pointer span, not a native keyboard button',()=>{
  pointerOnly(rotate,['className','aria-hidden','onPointerDown']);
  assert.match(rotate.parent.getText(source),/<RotateCw size=\{12\} \/>/);
});
test('unlocked Properties name the actual keyboard size and angle controls',()=>{
  const hint=one(find(props,n=>ts.isJsxText(n)&&n.getText(source).trim()==='Bàn phím: dùng Rộng, Cao và Góc xoay để chỉnh lớp.'),'keyboard hint');
  assert.equal(hint.parent.openingElement.tagName.getText(source),'p');
  assert.equal(attrs(hint.parent.openingElement).className,'"pod-helper-copy"');
  assert.ok(ts.isBinaryExpression(hint.parent.parent));
  assert.equal(hint.parent.parent.left.getText(source),'!layer.locked');
  assert.equal(hint.parent.parent.operatorToken.kind,ts.SyntaxKind.AmpersandAmpersandToken);
  const text=props.getText(source);
  for(const label of ['Rộng (%)','Cao (%)','Góc xoay'])assert.ok(text.includes(`label="${label}"`));
});
test('existing selected unlocked grip order and pointer capture handlers stay intact',()=>{
  assert.equal(attrs(resize).onPointerDown,'{(event) => onBegin(event, layer, handle)}');
  assert.equal(attrs(rotate).onPointerDown,"{(event) => onBegin(event, layer, 'rotate')}");
  const selected=one(find(layer,n=>ts.isBinaryExpression(n)&&n.left.getText(source)==='selected && !layer.locked'&&n.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken),'selected and unlocked grips');
  assert.ok(selected.right.getText(source).includes('HANDLES.map')&&selected.right.getText(source).includes('pod-layer-rotate'));
  const order=one(find(source,n=>ts.isVariableDeclaration(n)&&n.name.getText(source)==='HANDLES'),'HANDLE order');
  assert.deepEqual(order.initializer.elements.map(x=>x.text),['nw','n','ne','e','se','s','sw','w']);
  const begin=one(find(source,n=>ts.isVariableDeclaration(n)&&n.name.getText(source)==='beginDrag'),'beginDrag');
  const text=begin.getText(source);
  for(const fragment of ['if (layer.locked || !stageRef.current) return;','event.preventDefault();','event.stopPropagation();','(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);'])assert.ok(text.includes(fragment));
});
