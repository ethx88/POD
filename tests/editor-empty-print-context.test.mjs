import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {layerDrawsInk,layersForColor,layersFromLayout,resolvePrintSurface} from '../shared/print-layout.mjs';

const file='../src/editor/ProductEditor.tsx',source=readFileSync(new URL(file,import.meta.url),'utf8');
const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function one(predicate,label){const found=[];function visit(n){if(predicate(n))found.push(n);ts.forEachChild(n,visit);}visit(ast);assert.equal(found.length,1,label);return found[0];}
// Evaluate the exact current-stage derived expression, not a duplicate implementation.
const derived=one(n=>ts.isVariableDeclaration(n)&&n.name.getText(ast)==='currentPngNoInk','current PNG context');
const decision=Function('layers','shownLayers','layerDrawsInk','return '+derived.initializer.getText(ast));
const shouldHint=(stored,shown=stored)=>decision(stored,shown,layerDrawsInk);
const image=(src,visible=true)=>({id:'base',type:'image',src,visible});
const text=(text,visible=true)=>({id:'text',type:'text',text,visible,font:'Be Vietnam Pro',weight:400});
test('current PNG cue requires a nonempty stack and structural absence of any enabled source/text',()=>{
  for(const layers of [[image('marker',false)],[image('')],[text(' \t\n ')],[image(''),text('  '),text('A',false)]])
    assert.equal(shouldHint(layers),true);
  assert.equal(shouldHint([]),false,'empty list keeps its existing distinct error');
  for(const layers of [[image('marker')],[text('A')],[image('transparent-but-sourced.png')],[image('marker'),text('  '),image('',false)]])
    assert.equal(shouldHint(layers),false,'structurally present layers are not judged by pixels');
});
test('deliberate selected-color source removal or addition uses the resolved stack, not stored artwork fallback',()=>{
  const blank={surfaceId:'front',artworkUrl:'marker',layers:[image('marker')],colorArtworks:{navy:''}};
  const restored={surfaceId:'front',artworkUrl:'',layers:[image('')],colorArtworks:{navy:'marker'}};
  const snapshots=structuredClone([blank,restored]);
  assert.equal(shouldHint(blank.layers,layersForColor(blank,'navy','#24314b')),true);
  assert.equal(shouldHint(blank.layers,layersForColor(blank,'white','#ffffff')),false);
  assert.equal(shouldHint(restored.layers,layersForColor(restored,'navy','#24314b')),false);
  assert.deepEqual([blank,restored],snapshots,'no mutation or new history');
});
test('current resolved back face or cover can be structurally empty while another surface/page has artwork',()=>{
  for(const [empty,other,kind,view] of [['back','front','tshirt','back'],['cover','month-02','calendar','front']]){
    const catalog={selectedSurfaceId:empty,selectedColorId:'white',selectedSizeId:'one',
      typeSnapshot:{kind,templateKind:kind,surfaces:[{id:empty,views:[view]},{id:other,views:['front']}],sizes:[{id:'one'}]},
      layouts:[{surfaceId:empty,artworkUrl:'marker',layers:[image('marker',false)]},{surfaceId:other,artworkUrl:'marker',layers:[image('marker')]}]};
    const resolved=resolvePrintSurface(catalog,view,catalog.selectedSurfaceId);assert.equal(resolved.id,empty);
    const stored=layersFromLayout(catalog.layouts.find(l=>l.surfaceId===resolved.id));
    assert.equal(shouldHint(stored,layersForColor({layers:stored},catalog.selectedColorId,'#ffffff')),true);
    assert.equal(shouldHint(catalog.layouts.find(l=>l.surfaceId===other).layers),false);
  }
});
const footer=one(n=>ts.isJsxElement(n)&&n.openingElement.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText(ast)==='className'&&a.initializer?.getText(ast).includes('pod-canvas-foot')&&a.initializer?.getText(ast).includes('has-png-ink-context')),'actual editor footer');
function renderFooter(currentPngNoInk,message=''){
  const bindings={React,currentPngNoInk,message,exportSize:{width:295,height:413},surface:{dpi:150},selected:undefined,zoneWidthMm:50,zoneHeightMm:70};
  const code=ts.transpileModule('const element='+footer.getText(ast)+';', {compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
  return renderToStaticMarkup(Function(...Object.keys(bindings),code+';return element;')(...Object.values(bindings)));
}
test('actual footer passively explains only current PNG context while retaining ordinary status, bounds hint and no actions/live region',()=>{
  const cue='PNG mặt/trang này: Không có lớp ảnh/chữ có nội dung đang bật.';
  for(const message of ['', 'Đã xuất PNG 295 × 413px.', 'Đã xuất đủ 13 trang PNG và manifest trong ZIP.']){
    const present=renderFooter(true,message).replace(/<!--.*?-->/g,''),absent=renderFooter(false,message).replace(/<!--.*?-->/g,'');
    assert.ok(present.includes(cue)&&present.includes('has-png-ink-context')&&present.includes('pod-canvas-status-context'));
    assert.ok(!absent.includes(cue)&&!absent.includes('has-png-ink-context')&&!absent.includes('pod-canvas-status-context'));
    for(const markup of [present,absent]){
      assert.ok(markup.includes(message||'Bấm nền để bỏ chọn lớp.')&&markup.includes('295 × 413px · 150 DPI')&&markup.includes('Giữ Shift khi kéo góc để khóa tỉ lệ gốc'));
      assert.ok(!/aria-live|role="alert"|tabindex|<button|<input/i.test(markup));
    }
  }
});
