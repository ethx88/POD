import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType, validateProductType} from '../shared/catalog.mjs';
import {resolveSurfaceZone} from '../shared/print-layout.mjs';

// Exercise the real UI's pure numeric edit helpers; browser verification
// separately exercises NumberField raw input, blur, focus and the actual patch.
const text = readFileSync(new URL('../src/pages/ProductTypes.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProductTypes.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const min = ast.statements.filter(ts.isVariableStatement).find(node => node.declarationList.declarations.some(d => d.name.getText(ast) === 'MIN_ZONE'));
const helpers = ['numericZoneBounds', 'commitZoneEdge'].map(name => {
  const found = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.equal(found.length, 1, name);
  return found[0].getText(ast);
});
const js = ts.transpileModule([min.getText(ast), ...helpers, 'return {numericZoneBounds, commitZoneEdge};'].join('\n'), {
  compilerOptions: {target: ts.ScriptTarget.ES2022},
}).outputText;
const {numericZoneBounds, commitZoneEdge} = Function(js)();
function assertEdit(zone, index, percent, expected, kind = 'tshirt') {
  const before = [...zone];
  const next = commitZoneEdge(zone, index, percent);
  assert.deepEqual(zone, before);
  if (expected === null) {assert.equal(next, null);return;}
  assert.ok(next);
  for (let i=0;i<4;i++) {
    assert.ok(Math.abs(next[i]-expected[i]) <= 1e-12, 'edge '+i+': '+next[i]+' vs '+expected[i]);
    if (i !== index) assert.equal(next[i], zone[i], 'three other edges must not change');
  }
  const type = createProductType(kind);
  type.surfaces[0] = {...type.surfaces[0], zone: next};
  delete type.surfaces[0].quad;
  validateProductType(type);
}
const rect = [.32,.29,.68,.72];
test('numeric crosses clamp only the moved edge for flat and wrap geometry', () => {
  assertEdit(rect,0,99.9,[.63,.29,.68,.72]);
  assertEdit(rect,2,0,[.32,.29,.37,.72]);
  assertEdit(rect,1,100,[.32,.67,.68,.72]);
  assertEdit(rect,3,0,[.32,.29,.68,.34]);
  assertEdit([.18,.28,.58,.73],0,99.9,[.53,.28,.58,.73],'mug');
});
test('numeric valid endpoints and finite no-op leave unrelated coordinates intact', () => {
  assertEdit(rect,0,0,[0,.29,.68,.72]);
  assertEdit(rect,1,0,[.32,0,.68,.72]);
  assertEdit(rect,2,100,[.32,.29,1,.72]);
  assertEdit(rect,3,100,[.32,.29,.68,1]);
  assertEdit(rect,0,32,null);
  assertEdit(rect,0,NaN,null);
  assertEdit(rect,0,Infinity,null);
});
test('catalog-valid narrow spans are not inflated orthogonally or shrunk by a crossing', () => {
  const narrow = [.01,.2,.04,.3];
  assertEdit(narrow,1,15,[.01,.15,.04,.3]);
  assertEdit(narrow,0,3,null);
  assertEdit(narrow,2,2,null);
  assertEdit(narrow,2,4.5,[.01,.2,.045,.3]);
  assertEdit([.3,.01,.5,.03],0,20,[.2,.01,.5,.03]);
  assertEdit([.3,.01,.5,.03],3,2,null);
});
test('sub-step typed coordinates and rounded displays retain precision and no-op', () => {
  const fractional = [.32149,.2912,.68723,.7234];
  assertEdit(fractional,0,32.1,null);
  assertEdit(fractional,0,32.145,[.32145,.2912,.68723,.7234]);
  assertEdit(fractional,0,99.9,[.63723,.2912,.68723,.7234]);
  const narrow = [.01051,.2023,.04051,.3012];
  assertEdit(narrow,0,1.06,null);
  assertEdit(narrow,0,1,[.01,.2023,.04051,.3012]);
});
test('valid authored quads narrower than a legal rectangle require deliberate feasible expansion', () => {
  const type = createProductType('tshirt');
  const q = type.surfaces[0];
  delete q.zone;
  q.quad = [{x:.01,y:.1},{x:.025,y:.12},{x:.024,y:.9},{x:.011,y:.88}];
  const original = structuredClone(type);
  validateProductType(type);
  const zone = resolveSurfaceZone(q, type.kind, 'front');
  assert.equal(numericZoneBounds(zone,1).disabled,true);
  assert.equal(numericZoneBounds(zone,3).disabled,true);
  assert.equal(numericZoneBounds(zone,2).disabled,false);
  assertEdit(zone,1,15,null);
  assertEdit(zone,2,2.7,null);
  assertEdit(zone,2,3,[.01,.1,.03,.9]);
  assertEdit(zone,2,4,[.01,.1,.04,.9]);
  assert.deepEqual(type, original, 'helper must not modify authored quad or its type');
  const vertical = [.1,.01,.9,.025];
  assert.equal(numericZoneBounds(vertical,0).disabled,true);
  assertEdit(vertical,1,0,[.1,0,.9,.025]);
  const impossible = [.001,.1,.015,.9];
  assert.equal(numericZoneBounds(impossible,0).disabled,true);
  assertEdit(impossible,0,0,null);
});
