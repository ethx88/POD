import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {createProductType,createCatalogProduct,validateCatalogProduct,hasCatalogSnapshot,variantSku} from '../shared/catalog.mjs';

const source=ts.createSourceFile('Products.tsx',readFileSync(new URL('../src/pages/Products.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(predicate,root=source){const a=[];function visit(n){if(predicate(n))a.push(n);ts.forEachChild(n,visit)}visit(root);assert.ok(a.length<=1);return a[0]}
function js(text){return ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;}
function decl(name){return find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);}
const shared=['needsCatalogRepair','bulkPriceProduct'].map(n=>decl(n).getText(source)).join('\n');
const bulkPriceProduct=Function('validateCatalogProduct','hasCatalogSnapshot',js(shared+'\nreturn bulkPriceProduct;'))(validateCatalogProduct,hasCatalogSnapshot);
const planDecl=decl('planProductBulkPricing'),priceDecl=decl('bulkProductPrice');
const plan=planDecl&&priceDecl?Function(js(priceDecl.getText(source)+'\n'+planDecl.getText(source)+'\nreturn planProductBulkPricing;'))():null;
const price=priceDecl?Function(js(priceDecl.getText(source)+'\nreturn bulkProductPrice;'))():null;
const later=['stableSuffix','variantsForTypeUpdate'].map(n=>decl(n).getText(source)).join('\n');
const variantsForTypeUpdate=Function('variantSku',js(later+'\nreturn variantsForTypeUpdate;'))(variantSku);
const modal=decl('BulkPriceModal');
const applyCode=js(find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='apply',modal).getText(source)+'\nreturn apply;');

function bundle(id='p',prices=[10,20,.01,25],status='draft'){
 const type=createProductType('tshirt','type-'+id);
 type.colors=type.colors.slice(0,2);type.sizes=type.sizes.slice(0,2);
 type.sizes=type.sizes.map((s,i)=>({...s,price:i+10,cost:i+3}));
 type.combinations=type.colors.flatMap(c=>type.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 const p=createCatalogProduct(type,{id:'design',title:'QA',imageUrl:'/qa.png'},{id});
 p.title=id;p.status=status;p.price=prices[0];p.catalog.variants=p.catalog.variants.map((v,i)=>({...v,price:prices[i],enabled:i!==3,...(i===1?{priceOverride:true}:i===2?{priceOverride:false}:i===3?{priceOverride:true}:{})}));
 validateCatalogProduct(p);return p;
}
function disabled(){const x=bundle('none');x.catalog.variants.forEach(v=>v.enabled=false);validateCatalogProduct(x);return x;}
function legacy(id,price,status='draft'){const {catalog,...p}=bundle(id);return {...p,price,status};}
async function execute(previews,{mode='fixed',busy=false,reject}={}){
 const calls=[],notices=[],busyWrites=[];let refresh=0;
 const apply=Function('previews','busy','mode','bulkPriceProduct','setBusy','saveRecord','studio','onSaved',applyCode)(previews,busy,mode,bulkPriceProduct,v=>busyWrites.push(v),async (_collection,p)=>{calls.push(p);if(p.id===reject)throw Error('QA rejection');return p;},{notify:(...args)=>notices.push(args)},()=>refresh++);
 await apply();return {calls,notices,busyWrites,refresh};
}

test('initial and cleared blank or non-finite input have no actionable products',()=>{
 assert.ok(plan);
 const products=[bundle(),legacy('l',20),disabled()];
 for(const raw of ['',' ','NaN','Infinity']){
  const out=plan(products,'fixed',raw);assert.equal(out.valid,false);
  assert.ok(out.previews.every(p=>!p.actionable&&p.after===null));
 }
});
test('literal relative signed zero preserves valid sub-cent numbers and prior aggregate',()=>{
 assert.ok(plan&&price);const products=[bundle('p',[10.123,.011,10.004,25]),legacy('l',.011),disabled()];
 for(const mode of ['add','percent'])for(const raw of ['0','-0','0.00']){
  const out=plan(products,mode,raw);assert.equal(out.valid,true);
  assert.ok(out.previews.every(x=>!x.actionable&&JSON.stringify(x.before)===JSON.stringify(x.after)));
  assert.equal(price(.011,mode,Number(raw)),.011);
  assert.equal(products[0].price,10.123);
 }
});
test('rounded relative no-change is skipped before unrelated aggregate or override write',async()=>{
 assert.ok(plan);const products=[bundle(),legacy('l',20),disabled()];
 const out=plan(products,'add','0.004');assert.ok(out.previews.every(x=>!x.actionable&&JSON.stringify(x.before)===JSON.stringify(x.after)));
 const done=await execute(out.previews,{mode:'add'});assert.deepEqual(done,{calls:[],notices:[],busyWrites:[],refresh:0});
 assert.equal(products[0].price,10);
});
test('relative transform changes only numeric-changed rows, preserves other override identity and later inheritance',()=>{
 const x=bundle('mixed',[.99,100,1,25]),before=structuredClone(x);
 const transform=p=>Math.round(p*1.0001*100)/100;
 const next=bulkPriceProduct(x,transform,true);
 assert.equal(next.catalog.variants[0],x.catalog.variants[0]);assert.equal(next.catalog.variants[2],x.catalog.variants[2]);assert.equal(next.catalog.variants[3],x.catalog.variants[3]);
 assert.equal(next.catalog.variants[1].price,100.01);assert.equal(next.catalog.variants[1].priceOverride,true);
 assert.deepEqual(x,before);validateCatalogProduct(next);
 const latest=structuredClone(x.catalog.typeSnapshot);latest.revision+=1;latest.sizes=latest.sizes.map((s,i)=>({...s,price:i+30}));
 assert.deepEqual(variantsForTypeUpdate(next,latest,true).map(v=>v.price),[30,100.01,30,25]);
});
test('mixed nonzero sub-cent arithmetic keeps existing rounding and only actionable products',()=>{
 assert.ok(plan);const p=bundle('s',[10,20,.011,25]),cent=bundle('c',[10,20,30,25]),l=legacy('l',.011),n=disabled();
 const out=plan([p,cent,l,n],'add','0.001');assert.deepEqual(out.previews.map(x=>x.actionable),[true,false,true,false]);
 const next=bulkPriceProduct(p,out.previews[0].transform,true);
 assert.equal(next.catalog.variants[2].price,.01);assert.equal(next.catalog.variants[2].priceOverride,true);
 assert.equal(next.catalog.variants[0],p.catalog.variants[0]);assert.equal(next.catalog.variants[1],p.catalog.variants[1]);assert.equal(next.catalog.variants[3],p.catalog.variants[3]);
});
test('explicit absolute set-to-same and zero and negative clamping preserve intended semantics',()=>{
 const p=bundle('fixed',[20,20,20,25]),before=structuredClone(p);
 const same=bulkPriceProduct(p,()=>20);
 assert.ok(same.catalog.variants.filter(v=>v.enabled).every(v=>v.priceOverride===true));
 assert.equal(same.catalog.variants[3],p.catalog.variants[3]);
 const zero=bulkPriceProduct(p,()=>0);assert.equal(zero.price,0);validateCatalogProduct(zero);
 assert.throws(()=>bulkPriceProduct(bundle('ready',[20,20,20,25],'ready'),()=>0),/giá bán lớn hơn 0/);
 assert.deepEqual(p,before);
});
test('absolute plan is deliberate for same, zero and negative clamped draft, but disabled catalog is not a target',()=>{
 assert.ok(plan);const p=bundle('p',[20,20,20,25]),l=legacy('l',20),n=disabled();
 for(const raw of ['20','0','-5']){
  const out=plan([p,l,n],'fixed',raw);assert.deepEqual(out.previews.map(x=>x.actionable),[true,true,false]);
  assert.deepEqual(out.previews[2].before,out.previews[2].after);
  assert.equal(out.previews[0].after[0],raw==='20'?20:0);
 }
});
test('apply ignores blank/no-op and busy, and never calls save or refresh',async()=>{
 const preview=[{product:bundle(),transform:p=>p,actionable:false}];
 const a=await execute(preview,{mode:'add'});assert.deepEqual(a,{calls:[],notices:[],busyWrites:[],refresh:0});
 const b=await execute([{...preview[0],actionable:true}],{busy:true});assert.deepEqual(b,{calls:[],notices:[],busyWrites:[],refresh:0});
});
test('apply reports attempted versus skipped with existing validation and transport partial siblings',async()=>{
 const bad=bundle('Invalid',[20,20,20,25],'ready'),good=bundle('Valid'),transport=bundle('Reject'),n=disabled();
 const rows=[{product:bad,transform:()=>0,actionable:true},{product:n,transform:()=>0,actionable:false},{product:transport,transform:()=>18,actionable:true},{product:good,transform:()=>18,actionable:true}];
 const out=await execute(rows,{reject:'Reject'});
 assert.deepEqual(out.calls.map(p=>p.id),['Reject','Valid']);assert.equal(out.refresh,1);assert.deepEqual(out.busyWrites,[true,false]);
 assert.match(out.notices[0][0],/Đã lưu 1\/3\. Không đổi: 1 sản phẩm\. Lỗi: Invalid: .*Reject: QA rejection/);assert.equal(out.notices[0][1].error,true);
});
