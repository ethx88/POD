import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';

const textSlot={id:'name',type:'text',label:'Name',required:true,x:.2,y:.2,width:.5,height:.2,fontSize:64,maxLength:24};
function product(id,slots) {return {id,title:'Text slot fixture',kind:'tshirt',color:'#ffffff',price:29,status:'draft',artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},slots};}
async function fixture(t) {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'pod-text-slots-'));const app=await startServer({dataDir});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  return {app,post:value=>fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)})};
}
test('API rejects text slot rules outside storefront bounds before changing persisted records',async t=>{
  const {app,post}=await fixture(t);
  const cases=[['small font',{fontSize:1}],['large font',{fontSize:241}],['long input',{maxLength:501}],['empty input',{maxLength:0}],['fractional length',{maxLength:1.5}],['missing font',{fontSize:undefined}],['missing length',{maxLength:undefined}],['null font',{fontSize:null}],['null length',{maxLength:null}],['string font',{fontSize:'64'}],['string length',{maxLength:'24'}]];
  for(const [index,[name,changes]] of cases.entries()) await t.test(name,async()=>{
    const response=await post(product(`text-slot-${index}`,[{...textSlot}]));assert.equal(response.status,200,await response.clone().text());const saved=await response.json();
    const invalid={...saved,slots:[{...saved.slots[0],...changes}]};const rejected=await post(invalid);
    assert.equal(rejected.status,400,await rejected.clone().text());assert.match(await rejected.text(),/slot.*fontSize|slot.*maxLength/i);
    assert.deepEqual(await app.store.get('products',saved.id),saved);
  });
});
test('exact text rule bounds and UI-authored defaults persist without normalization',async t=>{
  const {app,post}=await fixture(t);
  for(const [index,rules] of [{fontSize:6,maxLength:1},{fontSize:240,maxLength:500},{fontSize:6.5,maxLength:24},{fontSize:64,maxLength:24}].entries()) {
    const draft=product(`valid-text-slot-${index}`,[{...textSlot,...rules}]);const before=structuredClone(draft);const response=await post(draft);
    assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.deepEqual(saved.slots,before.slots);assert.deepEqual((await app.store.get('products',saved.id)).slots,before.slots);assert.deepEqual(draft,before);
  }
  const source=await readFile(new URL('../src/pages/Customize.tsx',import.meta.url),'utf8');const ast=ts.createSourceFile('Customize.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let defaults;
  function visit(node) {if(ts.isFunctionDeclaration(node)&&node.name?.text==='addSlot') {function inner(item) {if(ts.isVariableDeclaration(item)&&item.name.getText(ast)==='created')defaults=item.initializer;ts.forEachChild(item,inner);}inner(node);}ts.forEachChild(node,visit);}
  visit(ast);assert.ok(defaults,'actual authored slot defaults exist');
  const code=ts.transpileModule(`const slot=${defaults.getText(ast)};`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const authored=Function('type','newId',code+'return slot;')('text',()=> 'authored');assert.equal(authored.fontSize,64);assert.equal(authored.maxLength,24);
  const response=await post(product('authored-defaults',[authored]));assert.equal(response.status,200,await response.clone().text());assert.deepEqual((await response.json()).slots,[authored]);
});
test('products without slots and image slots keep their existing persistence contract',async t=>{
  const {post,app}=await fixture(t);
  for(const [index,slots] of [undefined,[],[{id:'photo',type:'image',label:'Photo',required:false,x:.2,y:.2,width:.5,height:.2,fit:'contain'}]].entries()) {
    const response=await post(product(`non-text-slot-${index}`,slots));assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.deepEqual(saved.slots,slots);assert.deepEqual((await app.store.get('products',saved.id)).slots,slots);
  }
});
