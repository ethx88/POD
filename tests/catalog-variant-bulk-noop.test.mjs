import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType,createCatalogProduct,validateCatalogProduct,hasCatalogSnapshot,variantSku} from '../shared/catalog.mjs';

function source(file) {
  return ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function declaration(ast,name) {
  const found=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
  assert.equal(found.length,1,name);return found[0];
}
function js(code) {return ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;}
const variantsSource=source('../src/editor/CatalogVariants.tsx');
const helperCode=['planBulkPricing','bulkPrice','roundMoney'].map(name=>declaration(variantsSource,name).getText(variantsSource)).join('\n');
const {planBulkPricing,bulkPrice}=Function(js(helperCode+'\nreturn {planBulkPricing,bulkPrice};'))();
const apply=declaration(variantsSource,'CatalogVariants').body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='applyBulk');
assert.ok(apply);
const applyCode=js(apply.getText(variantsSource)+'\nreturn applyBulk;');
const productsSource=source('../src/pages/Products.tsx');
const laterCode=['stableSuffix','variantsForTypeUpdate'].map(name=>declaration(productsSource,name).getText(productsSource)).join('\n');
const variantsForTypeUpdate=Function('variantSku',js(laterCode+'\nreturn variantsForTypeUpdate;'))(variantSku);

function fixture(prices=[10,22.22,.01,10,25,.01]) {
  const type=createProductType('tshirt','type','QA type');
  type.colors=type.colors.slice(0,2);
  type.sizes=type.sizes.slice(0,3).map((size,i)=>({...size,price:[10,20,.01][i],cost:[3,4,null][i]}));
  type.combinations=type.colors.flatMap(color=>type.sizes.map(size=>({colorId:color.id,sizeId:size.id,enabled:true})));
  const product=createCatalogProduct(type,{id:'design',title:'QA',imageUrl:'/samples/qa.png'},{id:'product'});
  product.catalog.variants=product.catalog.variants.map((v,i)=>({...v,price:prices[i],enabled:i!==4}));
  product.catalog.variants[1].priceOverride=true;
  product.catalog.variants[3].priceOverride=false;
  product.catalog.variants[4].priceOverride=true;
  product.price=prices[0];
  validateCatalogProduct(product);
  const latest=structuredClone(type);latest.revision++;latest.sizes=latest.sizes.map((size,i)=>({...size,price:[11,21,.02][i]}));
  return {product,latest};
}
function simulate(catalog,mode,raw) {
  const bulkPlan=planBulkPricing(catalog.variants,mode,raw);
  const calls=[],amounts=[];
  Function('catalog','bulkPlan','onChange','setAmount',applyCode)(catalog,bulkPlan,v=>calls.push(v),v=>amounts.push(v))();
  return {bulkPlan,calls,amounts};
}
test('blank and non-finite input or no enabled rows have no preview or apply',()=>{
  const {product}=fixture(),catalog=product.catalog;
  for(const raw of ['', ' ', 'NaN','Infinity']){
    const s=simulate(catalog,'set',raw);
    assert.equal(s.bulkPlan,null);assert.deepEqual(s.calls,[]);assert.deepEqual(s.amounts,[]);
  }
  const disabled={...catalog,variants:catalog.variants.map(v=>({...v,enabled:false}))};
  const s=simulate(disabled,'add','10');assert.equal(s.bulkPlan,null);assert.deepEqual(s.calls,[]);
});
test('relative literal zero is identity, including signed zero and valid sub-cent prices',()=>{
  const {product,latest}=fixture([10.123,22.22,.011,10.004,25,.01]);
  const before=structuredClone(product);
  for(const mode of ['add','percent'])for(const raw of ['0','-0','0.00']){
    const s=simulate(product.catalog,mode,raw);
    assert.equal(s.bulkPlan.updates.size,0);assert.deepEqual(s.bulkPlan.range,[.01,22.22]);
    assert.deepEqual(s.calls,[]);assert.deepEqual(s.amounts,[]);
    assert.equal(bulkPrice(.011,mode,Number(raw)),.011);
    assert.deepEqual(product,before);
    assert.deepEqual(variantsForTypeUpdate(product,latest,true).map(v=>v.price),[11,22.22,.02,11,25,.02]);
  }
});
test('rounded relative no-change cannot create override or draft callback',()=>{
  const {product}=fixture(),before=structuredClone(product);
  const s=simulate(product.catalog,'add','0.004');
  assert.deepEqual(s.bulkPlan.range,[.01,22.22]);assert.equal(s.bulkPlan.updates.size,0);
  assert.deepEqual(s.calls,[]);assert.deepEqual(s.amounts,[]);assert.deepEqual(product,before);
});
test('mixed percent applies only changed enabled IDs and preserves exact other rows',()=>{
  const {product,latest}=fixture(),original=product.catalog.variants;
  const before=structuredClone(product);
  const s=simulate(product.catalog,'percent','1');
  assert.deepEqual(s.bulkPlan.range,[.01,22.44]);
  assert.deepEqual([...s.bulkPlan.updates],[[0,10.1],[1,22.44],[3,10.1]]);
  assert.equal(s.calls.length,1);assert.deepEqual(s.amounts,['']);
  const next=s.calls[0],rows=next.variants;
  assert.deepEqual(rows.map(v=>v.id),original.map(v=>v.id));
  for(const i of [2,4,5])assert.equal(rows[i],original[i],'unchanged rows preserve identity/override shape');
  for(const i of [0,1,3])assert.equal(rows[i].priceOverride,true);
  assert.deepEqual(rows.map(v=>v.price),[10.1,22.44,.01,10.1,25,.01]);
  const nextProduct={...product,catalog:next,price:rows[0].price};
  validateCatalogProduct(nextProduct);
  assert.deepEqual(variantsForTypeUpdate(nextProduct,latest,true).map(v=>v.price),[10.1,22.44,.02,10.1,25,.02]);
  assert.deepEqual(product,before);
});
test('explicit set-to-same remains deliberate, and set zero/negative add preserve draft policy',()=>{
  const {product}=fixture([10,10,10,10,25,10]);
  for(const [mode,raw,prices] of [
    ['set','10',[10,10,10,10,25,10]],
    ['set','0',[0,0,0,0,25,0]],
    ['add','-0.02',[9.98,9.98,9.98,9.98,25,9.98]],
    ['add','2.5',[12.5,12.5,12.5,12.5,25,12.5]],
  ]){
    const s=simulate(product.catalog,mode,raw);assert.equal(s.bulkPlan.updates.size,5);
    assert.equal(s.calls.length,1);assert.equal(s.calls[0].variants[4],product.catalog.variants[4]);
    const rows=s.calls[0].variants;assert.deepEqual(rows.map(v=>v.price),prices);
    assert.ok(rows.filter(v=>v.enabled).every(v=>v.priceOverride===true));
    validateCatalogProduct({...product,catalog:s.calls[0],price:prices[0]});
  }
});

test('read-compatible malformed duplicate IDs do not collapse distinct pricing rows',()=>{
  const {product}=fixture();
  const rows=product.catalog.variants;
  rows[2].id=rows[0].id;
  assert.ok(hasCatalogSnapshot(product), 'historical read shape can still reach the editor');
  assert.throws(()=>validateCatalogProduct(product), /Variant ids must be unique/);
  const before=structuredClone(product);
  const mixed=simulate(product.catalog,'percent','1');
  assert.deepEqual([...mixed.bulkPlan.updates],[[0,10.1],[1,22.44],[3,10.1]]);
  assert.equal(mixed.calls.length,1);
  assert.equal(mixed.calls[0].variants[2],rows[2], 'unchanged row sharing malformed ID stays untouched');
  assert.deepEqual(mixed.calls[0].variants.map(v=>v.price),[10.1,22.44,.01,10.1,25,.01]);
  const add=simulate(product.catalog,'add','2.5');
  assert.equal(add.calls.length,1);
  assert.deepEqual(add.calls[0].variants.map(v=>v.price),[12.5,24.72,2.51,12.5,25,2.51]);
  assert.equal(add.calls[0].variants[0].id,add.calls[0].variants[2].id);
  assert.equal(add.calls[0].variants[4],rows[4]);
  assert.deepEqual(product,before);
  assert.throws(()=>validateCatalogProduct({...product,catalog:add.calls[0]}),/Variant ids must be unique/);
});
