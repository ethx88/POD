import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
const {sanitizeRouteHash,writeRouteState,readRouteState,HOME_HASH}=createRequire(import.meta.url)('../electron/route-state.cjs');
test('encoded valid record IDs survive desktop detail and apply routes canonically',()=>{
 for(const id of ['a:b','a..b','a.b_c-9:part','x'.repeat(128)])for(const [prefix,suffix] of [['products',''],['product-types',''],['designs','/apply']]){
  const route='#/'+prefix+'/'+encodeURIComponent(id)+suffix;
  assert.equal(sanitizeRouteHash(route),route);
  assert.equal(sanitizeRouteHash('#/'+prefix+'/'+id+suffix),route);
 }
 assert.equal(sanitizeRouteHash('#/products/a%3ab'),'#/products/a%3Ab');
 assert.equal(sanitizeRouteHash('#/designs/a%3Ab/apply?type=x%3Ay'),'#/designs/a%3Ab/apply?type=x%3Ay');
});
test('route IDs decode exactly once and reject invalid segments',()=>{
 for(const id of ['%253A','a%2Fb','a%5Cb','a%00b','%2e%2e','%GG','a%','a%20b','x'.repeat(129),'a%3Fb'])assert.equal(sanitizeRouteHash('#/products/'+id),HOME_HASH);
 for(const route of ['#/%68ome','#/products/a/b','#/products//a','#/designs/a%253Ab/apply?type=x','#/designs/a%3Ab/apply?type=x%253Ay'])assert.equal(sanitizeRouteHash(route),HOME_HASH);
});
test('persisted encoded IDs reopen exactly with the same origin guard',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-route-colon-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'route-state');
 const route='#/designs/a%3Ab/apply?type=x%3Ay';assert.equal(await writeRouteState(file,route),route);assert.equal(await readRouteState(file),route);
 assert.equal(sanitizeRouteHash('http://127.0.0.1:4318/'+route,'http://127.0.0.1:4318'),route);
 assert.equal(sanitizeRouteHash('https://attacker.example/'+route,'http://127.0.0.1:4318'),HOME_HASH);
});

test('actual Product Types JSX route consumer decodes persisted IDs and encodes navigation',async()=>{
 const ts=await import('typescript');const source=await fs.readFile(new URL('../src/App.tsx',import.meta.url),'utf8');
 const tree=ts.createSourceFile('App.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let attributes;
 function visit(node){if(ts.isJsxSelfClosingElement(node)&&node.tagName.getText(tree)==='ProductTypesPage')attributes=node.attributes.properties;ts.forEachChild(node,visit);}visit(tree);assert.ok(attributes);
 const expression=name=>attributes.find(a=>ts.isJsxAttribute(a)&&a.name.text===name).initializer.expression.getText(tree);
 const evaluate=(text,scope)=>{const keys=Object.keys(scope);const js=ts.transpile('return ('+text+');',{target:ts.ScriptTarget.ES2022});return Function(...keys,js)(...Object.values(scope));};
 const storedType={id:'a:b'};const hash=sanitizeRouteHash('#/product-types/'+encodeURIComponent(storedType.id));const typeId=evaluate(expression('typeId'),{route:hash.slice(1)});assert.equal(typeId,storedType.id);assert.equal([storedType].find(t=>t.id===typeId),storedType);
 let route;evaluate(expression('onOpen'),{navigate:value=>{route=value;}})(storedType.id);assert.equal(route,'/product-types/a%3Ab');
});
