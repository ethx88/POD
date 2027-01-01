import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {createProductType,createCatalogProduct,validateCatalogProduct} from '../shared/catalog.mjs';

const path='../src/editor/CatalogVariants.tsx';
const source=ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const editor=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function one(root,pred,name){const found=[];function visit(n){if(pred(n))found.push(n);ts.forEachChild(n,visit)}visit(root);assert.equal(found.length,1,name);return found[0];}
const actual=one(source,n=>ts.isFunctionDeclaration(n)&&n.name?.text==='CatalogVariants','CatalogVariants');
const cell=one(source,n=>ts.isVariableDeclaration(n)&&n.name.getText(source)==='VariantCell','VariantCell');
const helpers=['planBulkPricing','bulkPrice','roundMoney','formatMoney'].map(name=>one(source,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(source));
const realCall=one(editor,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(editor)==='CatalogVariants','actual editor caller');
assert.equal(realCall.getText(editor),'<CatalogVariants catalog={catalog} onChange={(next) => updateCatalog(next)} />');
const compiled=ts.transpileModule([actual.getText(source).replace(/^export\s+/,''),'const '+cell.getText(source)+';',...helpers,'return {CatalogVariants,VariantCell};'].join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React},reportDiagnostics:true});
assert.deepEqual(compiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
const fn=Function('React','memo','useState','useMemo','useCallback','useRef','useEffect','Calculator','Check','Minus','Percent',compiled.outputText);
const Fragment=Symbol('fragment');
const React={Fragment,createElement(type,props,...children){return {type,props:{...(props??{}),children}}}};
const noIcon=()=>null;
const kids=x=>Array.isArray(x)?x.flatMap(kids):x&&typeof x==='object'&&'type'in x?[x,...kids(x.props.children)]:[];
const text=x=>Array.isArray(x)?x.map(text).join(''):x&&typeof x==='object'&&'type'in x?text(x.props.children):typeof x==='string'||typeof x==='number'?String(x):'';
const pick=(tree,pred,label)=>{const rows=kids(tree).filter(pred);assert.equal(rows.length,1,label);return rows[0];};
const stringify=x=>JSON.stringify(x,(_k,v)=>typeof v==='number'&&!Number.isFinite(v)?String(v):v);
const hash=x=>createHash('sha256').update(stringify(x)).digest('hex');
const stamp='2027-01-01T00:00:00.000Z';
function fixture(tag,prices=[12.25,20,7],enabled=[true,true,false]){
 const type=createProductType('tshirt','type-'+tag,'QA');type.createdAt=stamp;type.updatedAt=stamp;type.colors=type.colors.slice(0,1);type.sizes=type.sizes.slice(0,3);
 type.combinations=type.colors.flatMap(c=>type.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 const p=createCatalogProduct(type,{id:'design-'+tag,title:'QA',imageUrl:'/samples/qa.png',createdAt:stamp},{id:'product-'+tag});
 p.createdAt=stamp;p.price=prices[0];p.catalog.variants=p.catalog.variants.map((v,i)=>({...v,price:prices[i],enabled:enabled[i],...(i===1?{priceOverride:true}:i===2?{priceOverride:false}:{})}));
 assert.strictEqual(validateCatalogProduct(p),p);return p;
}
function render(p,mode,raw){
 let calls=[],amounts=[],modes=[],memo,states=0,rawWrites=[],display,editing,effects=[],cellMode=false;
 const useState=init=>{if(cellMode){display=typeof init==='function'?init():init;return [display,v=>{display=v;rawWrites.push(v)}];}return states++===0?[mode,v=>modes.push(v)]:[raw,v=>amounts.push(v)]};
 const hooks=[React,x=>x,useState,cb=>{memo=cb();return memo},cb=>cb,v=>{editing={current:v};return editing},cb=>effects.push(cb),noIcon,noIcon,noIcon,noIcon];
 const {CatalogVariants,VariantCell}=fn(...hooks);
 const before=structuredClone(p),tree=CatalogVariants({catalog:p.catalog,onChange:c=>calls.push(c)});assert.equal(states,2);
 const apply=pick(tree,x=>x.type==='button'&&x.props.className==='button primary','actual Apply button');
 const preview=pick(tree,x=>x.type==='p'&&x.props.className==='pod-bulk-preview','actual preview JSX');
 const amount=pick(tree,x=>x.type==='input'&&x.props.type==='number','actual amount');assert.equal(amount.props.value,raw);
 const rows=kids(tree).filter(x=>x.type===VariantCell);assert.equal(rows.length,3);
 function field(index,input,invoke=true){
  cellMode=true;const t=VariantCell(rows[index].props),n=pick(t,x=>x.type==='input'&&x.props.type==='number','actual individual field');
  assert.equal(n.props.value,String(p.catalog.variants[index].price));assert.equal(n.props.disabled,!p.catalog.variants[index].enabled);assert.equal(n.props.min,'0');assert.equal(n.props.step,'0.01');
  assert.equal(effects.length,1);effects[0]();rawWrites.length=0;assert.equal(editing.current,false);
  if(invoke){assert.equal(n.props.disabled,false);n.props.onFocus();assert.equal(editing.current,true);n.props.onChange({target:{value:input}});assert.equal(display,input);n.props.onBlur({target:{value:input}});assert.equal(editing.current,false);assert.equal(rawWrites.length,2);}
  return {raw:display,rawWrites,disabled:n.props.disabled};
 }
 return {p,before,calls,amounts,modes,plan:memo,apply:apply.props,preview:text(preview),field};
}
function validation(p,cat){if(!cat)return null;try{assert.strictEqual(validateCatalogProduct({...p,catalog:cat}).catalog,cat);return 'valid';}catch(e){return e.message;}}
function checkWrites(h,updates){
 const c=h.calls[0],rows=h.p.catalog.variants;
 assert.deepEqual(h.p,h.before,'source immutable');assert.deepEqual(h.modes,[]);
 if(!updates.length){assert.deepEqual(h.calls,[]);return;}
 assert.equal(h.calls.length,1);
 const expected=rows.map((row,i)=>updates.some(x=>x[0]===i)?{...row,price:updates.find(x=>x[0]===i)[1],priceOverride:true}:row);
 assert.deepEqual(c,{...h.p.catalog,variants:expected});
 for(let i=0;i<rows.length;i++){assert.equal(c.variants[i]===rows[i],!updates.some(x=>x[0]===i));}
}
function proof(name,kind,input,h,field=null){
 const c=h.calls[0]??h.p.catalog;
 console.log('PRICE_PROOF '+stringify({name,kind,input,source:hash(h.p),result:hash({...h.p,catalog:c}),sourceRows:h.p.catalog.variants,resultRows:c.variants,plan:h.plan?{range:h.plan.range,updates:[...h.plan.updates]}:null,preview:h.preview,applyDisabled:h.apply.disabled,applyText:text(h.apply.children),field,calls:h.calls.length,amountWrites:h.amounts,validator:validation(h.p,h.calls[0]),identicalRows:c.variants.map((v,i)=>v===h.p.catalog.variants[i])}));
}
function checkBulk(h,range,updates,valid='valid'){
 const p=h.p;
 if(range===null){assert.equal(h.plan,null);assert.equal(h.preview,'Nhập giá trị để xem khoảng giá sau khi áp dụng.');assert.equal(h.apply.disabled,true);assert.equal(text(h.apply.children),'Áp dụng '+p.catalog.variants.filter(x=>x.enabled).length+' biến thể');}
 else{assert.deepEqual(h.plan.range,range);assert.deepEqual([...h.plan.updates],updates);assert.equal(h.apply.disabled,!updates.length);assert.equal(text(h.apply.children),'Áp dụng '+updates.length+' biến thể');if(updates.length){const money=new Intl.NumberFormat('vi-VN',{style:'currency',currency:p.catalog.typeSnapshot.currency});assert.equal(h.preview,'Xem trước: '+money.format(range[0])+' - '+money.format(range[1]));}else assert.equal(h.preview,'Không có thay đổi giá sau khi tính.');}
 // Direct invocation checks the real guard even for a disabled Apply; not a browser click.
 h.apply.onClick();checkWrites(h,updates);assert.deepEqual(h.amounts,updates.length?['']:[]);assert.equal(validation(p,h.calls[0]),updates.length?valid:null);
}
const overflow=[
 ['set','set','1e308',[12.25,20,7],[Infinity,Infinity]],
 ['add','add','1e308',[12.25,20,7],[Infinity,Infinity]],
 ['percent','percent','1e308',[12.25,20,7],[Infinity,Infinity]],
 ['mixed-add','add','1e306',[12.25,1e306,7],[1e306,Infinity]],
 ['mixed-percent','percent','100',[12.25,1e306,7],[24.5,Infinity]],
];
for(const [name,mode,input,prices,old] of overflow){
 test('overflow '+name+' rejects entire variant bulk plan',()=>{
  const h=render(fixture(name,prices),mode,input);
  assert.ok(Number.isFinite(Number(input)));
  if(h.plan!==null)checkBulk(h,[old[0],Infinity],[[0,old[0]],[1,old[1]]],'Invalid variant price');
  else checkBulk(h,null,[]);
  proof(name,'bulk',input,h);
  assert.equal(h.plan,null,'computed overflow must disable the entire plan');
  assert.equal(h.calls.length,0);
 });
}
test('individual rounded overflow restores stored raw and never calls updater',()=>{
 const h=render(fixture('individual-overflow'),'set',''),f=h.field(0,'1e308');
 assert.ok(Number.isFinite(Number('1e308')));
 if(h.calls.length){assert.equal(f.raw,'Infinity');assert.deepEqual(f.rawWrites,['1e308','Infinity']);checkWrites(h,[[0,Infinity]]);assert.equal(validation(h.p,h.calls[0]),'Invalid variant price');}
 else{checkWrites(h,[]);assert.deepEqual(f.rawWrites,['1e308','12.25']);}
 proof('individual-overflow','individual','1e308',h,f);
 assert.equal(f.raw,'12.25','computed overflow must restore stored raw');
 assert.equal(h.calls.length,0);
});
test('normal bulk values preserve preview and apply exact changed rows, rounding and deliberate set',()=>{
 const capless=2**60;
 const rows=[
  ['normal-set','set','14.50',[14.5,14.5],[[0,14.5],[1,14.5]]],
  ['normal-add','add','1.25',[13.5,21.25],[[0,13.5],[1,21.25]]],
  ['normal-percent','percent','10',[13.48,22],[[0,13.48],[1,22]]],
  ['set-zero','set','0',[0,0],[[0,0],[1,0]]],
  ['set-negative','set','-4',[0,0],[[0,0],[1,0]]],
  ['set-same','set','12.25',[12.25,12.25],[[0,12.25],[1,12.25]]],
  ['negative-add','add','-1e308',[0,0],[[0,0],[1,0]]],
  ['negative-percent','percent','-1e308',[0,0],[[0,0],[1,0]]],
  ['large-finite','set','1152921504606846976',[capless,capless],[[0,capless],[1,capless]]],
  ['disabled-huge','percent','100',[24.5,40],[[0,24.5],[1,40]]],
 ];
 for(const [name,mode,raw,range,updates] of rows){const h=render(fixture(name,name==='disabled-huge'?[12.25,20,1e308]:[12.25,20,7]),mode,raw);checkBulk(h,range,updates);proof(name,'bulk',raw,h);}
});
test('blank, nonfinite and all-disabled bulk have no plan or caller, relative no-op keeps sub-cent values',()=>{
 for(const [i,raw] of ['',' ','NaN','Infinity','-Infinity','1e309','abc'].entries()){
  const h=render(fixture('invalid-'+i),'set',raw);checkBulk(h,null,[]);proof('invalid-'+i,'bulk',raw,h);
 }
 const h=render(fixture('none',[1e308,2,7],[false,false,false]),'set','1e308');checkBulk(h,null,[]);proof('none','bulk','1e308',h);
 for(const [name,mode,raw,prices,range] of [
  ['zero-add','add','-0',[12.251,1e308,7],[12.251,1e308]],
  ['zero-percent','percent','0',[12.251,1e308,7],[12.251,1e308]],
  ['rounded-noop','add','0.004',[12.25,20,7],[12.25,20]],
 ]){
  const f=render(fixture(name,prices),mode,raw);checkBulk(f,range,[]);proof(name,'bulk',raw,f);
 }
});
test('individual normal rounding, zero, blank/nonfinite/no-op and disabled field stay exact',()=>{
 for(const [name,input,raw,updates] of [
  ['i-normal','14.50','14.5',[[0,14.5]]],['i-round','14.567','14.57',[[0,14.57]]],['i-zero','0','0',[[0,0]]],['i-negative','-1e308','0',[[0,0]]],
  ['i-same','12.25','12.25',[]],['i-blank','','12.25',[]],['i-nonfinite','1e309','12.25',[]],['i-invalid','NaN','12.25',[]],
  ['i-large','1152921504606846976','1152921504606847000',[[0,2**60]]],
 ]){
  const h=render(fixture(name),'set',''),f=h.field(0,input);assert.equal(f.raw,raw);assert.deepEqual(f.rawWrites,[input,raw]);checkWrites(h,updates);assert.equal(validation(h.p,h.calls[0]),updates.length?'valid':null);assert.deepEqual(h.amounts,[]);proof(name,'individual',input,h,f);
 }
 const h=render(fixture('i-disabled'),'set',''),f=h.field(2,'',false);assert.equal(f.disabled,true);assert.equal(f.raw,'7');assert.deepEqual(f.rawWrites,[]);checkWrites(h,[]);proof('i-disabled','individual','',h,f);
});
