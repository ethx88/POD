import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,createCatalogProduct,hasCatalogSnapshot,validateCatalogProduct,validateProductType,validateStoreOverrides} from '../shared/catalog.mjs';
import {PRODUCT_KINDS} from '../shared/product-kinds.mjs';

const src=(path,kind)=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,kind);
const list=src('../src/pages/Products.tsx',ts.ScriptKind.TSX),server=src('../server/index.mjs',ts.ScriptKind.JS),shopify=src('../server/shopify.mjs',ts.ScriptKind.JS);
function one(root,pred,name){const hits=[];function walk(n){if(pred(n))hits.push(n);ts.forEachChild(n,walk);}walk(root);assert.equal(hits.length,1,name);return hits[0];}
const decl=(root,name)=>one(root,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(root).replace(/^export\s+/,'');
const variable=(root,name)=>one(root,n=>ts.isVariableDeclaration(n)&&n.name.getText(root)===name,name).getText(root);
function compile(code,ret,bindings){
 const o=ts.transpileModule(code+'\nreturn '+ret+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React},reportDiagnostics:true});
 assert.deepEqual(o.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),o.outputText)(...Object.values(bindings));
}
const serverNames=['assertObject','assertString','assertId','assertFinite','validatePlacement','validateSlots','safeAssetUrl','validateRasterArtworkSource','validateRecord'];
const serverCode=[one(server,n=>ts.isClassDeclaration(n)&&n.name?.text==='HttpError','HttpError').getText(server),'const '+variable(server,'ID_PATTERN')+';','const '+variable(server,'PRODUCT_KIND_SET')+';',...serverNames.map(n=>decl(server,n)),decl(shopify,'validateProductTags'),decl(shopify,'validateProductDescription')].join('\n');
const validateRecord=compile(serverCode,'validateRecord',{PRODUCT_KINDS,validateCatalogProduct,validateProductType,validateStoreOverrides});
const parent=one(list,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(list)==='BulkPriceModal','actual ProductsPage modal mount');
const attr=(node,name)=>one(node,n=>ts.isJsxAttribute(n)&&n.name.getText(list)===name,name).initializer.expression.getText(list);
assert.equal(attr(parent,'products'),'selectedProducts');
assert.equal(variable(list,'selectedProducts'),'selectedProducts = all.filter((product) => selected.has(product.id) && !needsCatalogRepair(product))');
const savedSource=attr(parent,'onSaved'),closeSource=attr(parent,'onClose');
assert.equal(savedSource,'() => {setPriceEditing(false); setSelected(new Set()); void studio.refresh();}');
assert.equal(closeSource,'() => setPriceEditing(false)');
const modalCode=['needsCatalogRepair','priceLabel','bulkProductPrice','planProductBulkPricing','bulkPriceProduct','BulkPriceModal'].map(n=>decl(list,n)).join('\n');
const React={createElement:(type,props,...children)=>({type,props:{...(props??{}),children}})};
const Modal=Symbol('Modal');
const nodes=x=>Array.isArray(x)?x.flatMap(nodes):x&&typeof x==='object'&&'type'in x?[x,...nodes(x.props.children)]:[];
const text=x=>Array.isArray(x)?x.map(text).join(''):x&&typeof x==='object'&&'type'in x?text(x.props.children):typeof x==='string'||typeof x==='number'?String(x):'';
function pick(x,pred,label){const hits=nodes(x).filter(pred);assert.equal(hits.length,1,label);return hits[0];}
const wire=x=>JSON.stringify(x,(_k,v)=>typeof v==='number'&&!Number.isFinite(v)?{$number:String(v)}:v);
const hash=x=>createHash('sha256').update(wire(x)).digest('hex');
const stamp='2027-01-02T00:00:00.000Z',BIG=2**1017,HUGE=2**1018,INF=Infinity;
const C=(id,prices=[12.25,20,7],status='draft',currency='USD')=>({id,prices,status,currency,kind:'catalog',enabled:[true,true,false]});
const L=(id,price=20,status='draft')=>({id,prices:[price],status,currency:'USD',kind:'legacy'});
const N=(id='none',prices=[12.25,20,7])=>({...C(id,prices),enabled:[false,false,false]});
function fixture(spec){
 const type=createProductType('tshirt','type-'+spec.id,'QA Price');
 type.createdAt=stamp;type.updatedAt=stamp;type.currency=spec.currency;
 type.colors=type.colors.slice(0,1);type.sizes=type.sizes.slice(0,3);
 type.sizes=type.sizes.map((s,i)=>({...s,price:10+i,cost:3+i}));
 type.combinations=type.colors.flatMap(c=>type.sizes.map(s=>({colorId:c.id,sizeId:s.id,enabled:true})));
 const p=createCatalogProduct(type,{id:'design-'+spec.id,title:'QA',imageUrl:'/samples/qa.png',createdAt:stamp},{id:spec.id,batchId:'batch-qa'});
 Object.assign(p,{title:spec.id,createdAt:stamp,revision:7,status:spec.status,price:spec.prices[0],tags:['QA','Tiếng Việt'],description:'QA giữ nguyên',descriptionHtml:'<p>QA giữ nguyên</p>'});
 if(spec.kind==='legacy'){delete p.catalog;delete p.storeOverrides;}
 else{
  p.catalog.variants=p.catalog.variants.map((v,i)=>({...v,price:spec.prices[i],enabled:spec.enabled[i],...(i===1?{priceOverride:true}:i===2?{priceOverride:false}:{})}));
  p.storeOverrides={'qa-store':{currency:spec.currency,prices:{[p.catalog.variants[0].id]:31}}};
  assert.strictEqual(validateCatalogProduct(p),p);
 }
 validateRecord('products',structuredClone(p));assert.equal(hasCatalogSnapshot(p),spec.kind==='catalog');return p;
}
const targets=p=>p.catalog?p.catalog.variants.filter(v=>v.enabled).map(v=>v.price):[p.price];
const pair=xs=>[Math.min(...xs),Math.max(...xs)];
const money=(range,currency)=>{
 if(range===null)return '—';
 const f=new Intl.NumberFormat('vi-VN',{style:'currency',currency,maximumFractionDigits:currency==='VND'?0:2});
 return range[0]===range[1]?f.format(range[0]):f.format(range[0])+' - '+f.format(range[1]);
};
const err='Sản phẩm sẵn sàng cần giá bán lớn hơn 0 sau khi làm tròn.';
const invalid='Giá sau cập nhật vượt giới hạn tính toán. Hãy nhập giá trị nhỏ hơn.';
const cases=[];
function row(name,mode,raw,specs,computed,opts={}){cases.push({name,mode,raw,specs,computed,rawOK:true,overflow:false,busy:false,errors:{},reject:[],...opts});}
row('fixed-overflow','fixed',String(HUGE),[C('cat'),L('legacy'),N()],[[INF,INF],[INF],[]],{overflow:true,errors:{cat:err,legacy:err}});
row('add-overflow','add','1e308',[C('cat'),L('legacy'),N()],[[INF,INF],[INF],[]],{overflow:true,errors:{cat:err,legacy:err}});
row('percent-overflow','percent','1e308',[C('cat'),L('legacy'),N()],[[INF,INF],[INF],[]],{overflow:true,errors:{cat:err,legacy:err}});
row('mixed-add-first','add',String(BIG),[C('mixed',[12.25,BIG,7]),L('sibling'),N()],[[BIG,INF],[BIG],[]],{overflow:true,errors:{mixed:'Invalid variant price'}});
row('mixed-add-last','add',String(BIG),[L('sibling'),N(),C('mixed',[12.25,BIG,7])],[[BIG],[],[BIG,INF]],{overflow:true,errors:{mixed:'Invalid variant price'}});
row('mixed-percent-first','percent','100',[C('mixed',[12.25,BIG,7]),L('sibling'),N()],[[24.5,INF],[40],[]],{overflow:true,errors:{mixed:'Invalid variant price'}});
row('mixed-percent-last','percent','100',[L('sibling'),C('mixed',[12.25,BIG,7]),N()],[[40],[24.5,INF],[]],{overflow:true,errors:{mixed:'Invalid variant price'}});
row('ready-mixed-percent','percent','100',[C('mixed',[12.25,BIG,7],'ready'),L('sibling')],[[24.5,INF],[40]],{overflow:true,errors:{mixed:err}});
row('legacy-overflow-first','percent','100',[L('wide',BIG),C('sibling')],[[INF],[24.5,40]],{overflow:true,errors:{wide:err}});
row('legacy-overflow-last','percent','100',[C('sibling'),L('wide',BIG)],[[24.5,40],[INF]],{overflow:true,errors:{wide:err}});
row('addition-before-rounding-overflow','add','1e308',[L('wide',1e308)],[[INF]],{overflow:true,errors:{wide:err}});
row('overflow-then-correct-input','fixed',String(HUGE),[C('cat'),L('legacy'),N()],[[INF,INF],[INF],[]],{overflow:true,errors:{cat:err,legacy:err},correct:'25',correctComputed:[[25,25],[25],[]]});
row('blank','fixed','',[C('cat'),L('legacy'),N()],null,{rawOK:false});
row('whitespace','fixed','   ',[C('cat'),L('legacy')],null,{rawOK:false});
row('raw-infinity','fixed','Infinity',[C('cat'),L('legacy')],null,{rawOK:false});
row('raw-nan','add','NaN',[C('cat'),L('legacy')],null,{rawOK:false});
row('raw-exponent-overflow','percent','1e309',[C('cat'),L('legacy')],null,{rawOK:false});
for(const mode of ['add','percent'])for(const raw of ['0','-0'])row(mode+'-'+(raw==='0'?'zero':'negative-zero'),mode,raw,[C('cat',[10.123,.011,7]),L('legacy',.011),N()],[[10.123,.011],[.011],[]]);
row('rounded-noop','add','.004',[C('cat'),L('legacy'),N()],[[12.25,20],[20],[]]);
row('mixed-subcent','add','.001',[C('cat',[12.25,.011,7]),L('legacy',.011),N()],[[12.25,.01],[.01],[]]);
row('fixed-same','fixed','20',[C('cat',[20,20,7]),L('legacy'),N()],[[20,20],[20],[]]);
row('fixed-zero','fixed','0',[C('cat'),L('legacy'),N()],[[0,0],[0],[]]);
row('negative-fixed-clamp','fixed','-1e308',[C('cat'),L('legacy')],[[0,0],[0]]);
row('negative-add-clamp','add','-1e308',[C('cat'),L('legacy')],[[0,0],[0]]);
row('negative-percent-overflow-clamps','percent','-1e308',[C('cat',[12.25,BIG,7]),L('legacy',BIG)],[[0,0],[0]]);
row('finite-huge','fixed',String(BIG),[C('cat'),L('legacy'),N()],[[BIG,BIG],[BIG],[]]);
row('finite-large-integer','fixed',String(2**60),[C('cat',[12.25,20,7],'draft','VND'),L('legacy')],[[2**60,2**60],[2**60]]);
row('disabled-huge-ignored','percent','100',[C('cat',[12.25,20,BIG]),L('legacy')],[[24.5,40],[40]]);
row('all-disabled-huge-input','fixed',String(HUGE),[N('none',[BIG,20,7])],[[]]);
row('ready-and-synced-zero-partial','fixed','0',[C('ready',[12.25,20,7],'ready'),C('draft'),C('synced',[12.25,20,7],'synced'),L('legacy',20,'ready'),N()],[[0,0],[0,0],[0,0],[0],[]],{errors:{ready:err,synced:err,legacy:err}});
row('transport-partial','add','5',[C('reject'),N(),L('ok')],[[17.25,25],[],[25]],{reject:['reject']});
row('busy-normal','fixed','25',[C('cat'),L('legacy')],[[25,25],[25]],{busy:true});
row('ordinary-percent','percent','-20',[C('cat'),L('legacy')],[[9.8,16],[16]]);
row('ordinary-add','add','2.25',[C('cat'),L('legacy')],[[14.5,22.25],[22.25]]);
row('clear-input','fixed','25',[C('cat'),L('legacy'),N()],[[25,25],[25],[]],{correct:'',correctComputed:null});
const recordSummary=(collection,record)=>({collection,id:record.id,hash:hash(record),price:record.price,revision:record.revision,status:record.status,variants:record.catalog?.variants.map(v=>({id:v.id,price:v.price,enabled:v.enabled,...('priceOverride'in v?{priceOverride:v.priceOverride}:{})}))??null});
function expectedRecord(p,next,mode){
 if(!p.catalog)return {...p,price:next[0]};
 let i=0;
 const variants=p.catalog.variants.map(v=>{
  if(!v.enabled)return v;
  const price=next[i++];
  return mode!=='fixed'&&price===v.price?v:{...v,price,priceOverride:true};
 });
 assert.equal(i,next.length);
 return {...p,price:Math.min(...next),catalog:{...p.catalog,variants}};
}
function expectedView(c,products,desired){
 assert.equal(c.rawOK,c.raw.trim()!==''&&Number.isFinite(Number(c.raw)));
 assert.equal(c.computed===null,!c.rawOK);
 const block=desired&&c.overflow,valid=c.rawOK&&!block;
 const previews=products.map((p,i)=>{
  const input=targets(p),next=valid?c.computed[i]:input;
  assert.equal(input.length,next.length);
  const before=pair(input.length?input:[p.price]),after=valid?pair(input.length?next:[p.price]):null;
  const actionable=valid&&input.length>0&&(c.mode==='fixed'||next.some((n,j)=>n!==input[j]));
  const currency=p.catalog?.typeSnapshot.currency??'USD';
  return {id:p.id,before,after,transformed:next,actionable:!!actionable,beforeText:money(before,currency),afterText:money(after,currency),sameProduct:true};
 });
 const count=previews.filter(p=>p.actionable).length;
 return {planValid:valid,invalidResult:block,rows:previews,actionableCount:count,raw:c.raw,mode:c.mode,
  title:'Chỉnh giá '+products.length+' sản phẩm',amountLabel:c.mode==='fixed'?'Giá mới':c.mode==='add'?'Số tiền cộng thêm':'Phần trăm tăng',
  status:block?invalid:!valid?'Nhập giá trị để xem trước.':count===0?'Không có giá nào thay đổi.':'Sẽ xử lý '+count+'/'+products.length+' sản phẩm; bỏ qua '+(products.length-count)+' không đổi.',
  applyDisabled:c.busy||count===0,applyText:c.busy?'Đang lưu...':'Xác nhận cập nhật',cancelDisabled:c.busy,
  modeButtons:['Đặt giá','Cộng số tiền','Tăng phần trăm'].map((label,i)=>({label,active:['fixed','add','percent'][i]===c.mode})),inputStep:'0.01',
  unit:c.mode==='percent'?'%':'theo tiền tệ từng sản phẩm'};
}
function expected(c,products,desired){
 const initial=expectedView(c,products,desired);
 const active=c.correct!==undefined?{...c,raw:c.correct,computed:c.correctComputed,rawOK:c.correct.trim()!==''&&Number.isFinite(Number(c.correct)),overflow:false,errors:{},reject:[]}:c;
 const final=c.correct!==undefined?expectedView(active,products,desired):initial;
 const events=c.correct!==undefined?[['raw',c.correct]]:[];
 const models=[],requests=[],notices=[],failures=[],success=[];
 const todo=final.rows.filter(x=>x.actionable);
 if(!c.busy&&todo.length){
  events.push(['busy',true]);
  for(const v of todo){
   const p=products.find(p=>p.id===v.id);
   if(active.errors[p.id]){failures.push(p.title+': '+active.errors[p.id]);continue;}
   const model=expectedRecord(p,v.transformed,active.mode);
   validateRecord('products',structuredClone(model));
   models.push(model);requests.push(recordSummary('products',model));events.push(['save',p.id]);
   if(active.reject.includes(p.id)){failures.push(p.title+': QA transport rejection');continue;}
   success.push(p.id);
  }
  const skipped=products.length-todo.length;
  const skip=skipped?' Không đổi: '+skipped+' sản phẩm.':'';
  const notice=failures.length?['Đã lưu '+success.length+'/'+todo.length+'.'+skip+' Lỗi: '+failures.join('; '),{error:true}]:['Đã cập nhật giá cho '+todo.length+' sản phẩm.'+skip,null];
  notices.push(notice);events.push(['busy',false],['notify',notice],['priceEditing',false],['selected',[]],['refresh']);
 }
 return {view:initial,corrected:c.correct!==undefined?final:null,events,requests,models,notices,accepted:success,sourceUnchanged:true};
}
async function actual(c,products){
 const before=structuredClone(products),events=[],requests=[],models=[],notices=[],accepted=[];
 let raw=c.raw,mode=c.mode,busy=c.busy,currentPlan,stateIndex,tree;
 const studio={notify:(message,options)=>{const n=[message,options??null];notices.push(n);events.push(['notify',n]);},refresh:async()=>{events.push(['refresh']);}};
 const setPriceEditing=x=>events.push(['priceEditing',x]),setSelected=x=>{assert.ok(x instanceof Set);events.push(['selected',[...x]]);};
 const onSaved=compile('',savedSource,{setPriceEditing,setSelected,studio}),onClose=compile('',closeSource,{setPriceEditing});
 const saveRecord=async(collection,record)=>{
  assert.equal(collection,'products');
  const p=products.find(p=>p.id===record.id);
  assert.ok(p);assert.equal(record.revision,p.revision);assert.equal(record.status,p.status);
  validateRecord(collection,structuredClone(record));
  if(record.catalog){
   assert.strictEqual(validateCatalogProduct(record),record);
   for(let i=0;i<record.catalog.variants.length;i++){
    const old=p.catalog.variants[i],v=record.catalog.variants[i];
    assert.equal(v===old,!old.enabled||(mode!=='fixed'&&v.price===old.price),'actual row identity');
   }
  }
  models.push(record);requests.push(recordSummary(collection,record));events.push(['save',record.id]);
  if(c.reject.includes(record.id))throw Error('QA transport rejection');
  accepted.push(record.id);return record;
 };
 const useState=initial=>{const i=stateIndex++;
  if(i===0){assert.equal(initial,'fixed');return [mode,v=>{mode=v;events.push(['mode',v]);}];}
  if(i===1){assert.equal(initial,'');return [raw,v=>{raw=v;events.push(['raw',v]);}];}
  assert.equal(i,2);assert.equal(initial,false);return [busy,v=>{busy=v;events.push(['busy',v]);}];
 };
 const useMemo=(f,deps)=>{assert.deepEqual(deps,[mode,products,raw]);currentPlan=f();return currentPlan;};
 const render=compile(modalCode,'BulkPriceModal',{React,Modal,useState,useMemo,useStudio:()=>studio,saveRecord,hasCatalogSnapshot,validateCatalogProduct});
 function draw(){
  stateIndex=0;tree=render({products,onSaved,onClose});assert.equal(stateIndex,3);assert.equal(tree.type,Modal);assert.strictEqual(tree.props.onClose,onClose);
  const input=pick(tree,x=>x.type==='input'&&x.props.type==='number','actual input');
  const modes=pick(tree,x=>x.props.className==='pc-price-modes','actual modes');
  const amount=pick(tree,x=>x.props.className==='pc-bulk-value','actual amount');
  const label=pick(tree,x=>x.type==='label'&&x.props.className==='field','actual label');
  const table=pick(tree,x=>x.props.className==='pc-price-preview','actual preview');
  const status=pick(tree,x=>x.type==='p'&&x.props.role==='status','actual role status');
  const apply=pick(tree,x=>x.type==='button'&&x.props.className==='button primary','actual apply');
  const cancel=pick(tree,x=>x.type==='button'&&x.props.className==='button','actual cancel');
  const data=nodes(table).filter(x=>x.type==='div'&&x.props.key!==undefined);
  assert.equal(data.length,products.length);
  const rows=currentPlan.previews.map((v,i)=>{
   const r=data[i],p=products[i];assert.equal(r.props.key,p.id);
   assert.equal(text(pick(r,x=>x.type==='strong','row title')),p.title);
   return {id:v.product.id,before:v.before,after:v.after,transformed:targets(p).map(v.transform),actionable:v.actionable,beforeText:text(pick(r,x=>x.type==='span','before')),afterText:text(pick(r,x=>x.type==='b','after')),sameProduct:v.product===p};
  });
  return {view:{planValid:currentPlan.valid,invalidResult:currentPlan.invalidResult===true,rows,actionableCount:rows.filter(x=>x.actionable).length,raw:input.props.value,mode,
   title:tree.props.title,amountLabel:text(label.props.children[0]),status:text(status),applyDisabled:apply.props.disabled,applyText:text(apply),cancelDisabled:cancel.props.disabled,
   modeButtons:nodes(modes).filter(x=>x.type==='button').map(x=>({label:text(x),active:x.props.className==='active'})),inputStep:input.props.step,unit:text(pick(amount,x=>x.type==='span','unit'))},input,apply};
 }
 const first=draw();let last=first;
 if(c.correct!==undefined){first.input.props.onChange({target:{value:c.correct}});last=draw();}
 assert.equal(last.apply.props.onClick(),undefined);
 // The real JSX callback returns void. Drain the immediate promises from the
 // synthetic save boundary, not a browser event loop or external transport.
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(products,before,'source immutable');
 return {view:first.view,corrected:c.correct!==undefined?last.view:null,events,requests,models,notices,accepted,sourceUnchanged:true};
}
for(const c of cases)test('list bulk result '+c.name,async()=>{
 const products=c.specs.map(fixture);
 if(c.overflow){assert.ok(c.rawOK&&Number.isFinite(Number(c.raw)));assert.ok(c.computed.some(a=>a.some(n=>!Number.isFinite(n))));}
 else if(c.rawOK)assert.ok(c.computed.every(a=>a.every(Number.isFinite)));
 const old=expected(c,products,false),desired=expected(c,products,true),got=await actual(c,products);
 assert.ok(isDeepStrictEqual(got,old)||isDeepStrictEqual(got,desired),'strict whole old or desired observation: '+c.name);
 if(!c.overflow)assert.deepEqual(old,desired,'literal control');
 const summarize=({models,...x})=>({...x,modelHashes:models.map(hash)});
 console.log('LIST_PRICE_PROOF '+wire({name:c.name,mode:c.mode,raw:c.raw,overflow:c.overflow,rawOK:c.rawOK,busy:c.busy,correction:c.correct??null,specs:c.specs,expectedComputed:c.computed,source:products,sourceHashes:products.map(hash),old:summarize(old),desired:summarize(desired),actual:summarize(got)}));
 assert.equal(isDeepStrictEqual(got,desired),true,'computed nonfinite must block the entire selected plan: '+c.name);
});
