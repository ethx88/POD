import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {createProductType,createCatalogProduct,hasCatalogSnapshot,validateProductType,validateCatalogProduct,validateStoreOverrides,variantSku,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {constrainSurfacePlacement,fitLayerToSurfaces,resolvePrintSurface} from '../shared/print-layout.mjs';
import {createCalendarLayers,normalizeCalendarYear} from '../shared/calendar.mjs';
import {CURRENT_MOCKUP_RECIPE_REVISION,catalogVisualState,countCurrentApprovedMockups} from '../shared/mockup-readiness.mjs';
const src=(p,k)=>ts.createSourceFile(p,readFileSync(new URL(p,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,k);
const source=src('../src/pages/Products.tsx',ts.ScriptKind.TSX),editor=src('../src/editor/ProductEditor.tsx',ts.ScriptKind.TSX);
function find(root,pred){const a=[];function walk(n){if(pred(n))a.push(n);ts.forEachChild(n,walk);}walk(root);return a;}
function one(root,pred,label){const a=find(root,pred);assert.equal(a.length,1,label);return a[0];}
const decl=(root,name)=>one(root,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name,name).getText(root).replace(/^export\s+/,'');
function compile(code,ret,bindings={}){
 const x=ts.transpileModule(code+'\nreturn '+ret+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React},reportDiagnostics:true});
 assert.deepEqual(x.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),x.outputText)(...Object.values(bindings));
}
const mount=one(source,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(source)==='UpdateTypeModal','actual ProductsPage update modal mount');
const attr=(name)=>one(mount,n=>ts.isJsxAttribute(n)&&n.name.getText(source)===name,name).initializer.expression.getText(source);
assert.equal(attr('product'),'updating');assert.equal(attr('latest'),'state.productTypes.find((type) => type.id === updating.catalog?.typeId)');
const onSavedCode=attr('onSaved'),onCloseCode=attr('onClose');assert.equal(onSavedCode,'() => {setUpdating(null); void studio.refresh();}');assert.equal(onCloseCode,'() => setUpdating(null)');
const modalCode=['priceLabel','stableSuffix','typeUpdateVisualSignature','typeUpdateChangesVisualState','projectTypeUpdateGroups','variantsForTypeUpdate','priceRangeForType','surfaceSummary','UpdateTypeModal'].map(n=>decl(source,n)).join('\n');
const getSurfaceLayout=compile(decl(editor,'getSurfaceLayout'),'getSurfaceLayout');
const cardProps=compile(['readableCatalog','productCardPreviewProps'].map(n=>decl(source,n)).join('\n'),'productCardPreviewProps',{hasCatalogSnapshot});
const React={Fragment:Symbol('Fragment'),createElement:(type,props,...children)=>({type,props:{...(props??{}),children}})};
const Modal=Symbol('Modal'),RefreshCw=Symbol('RefreshCw');
const nodes=x=>Array.isArray(x)?x.flatMap(nodes):x&&typeof x==='object'&&'type'in x?[x,...nodes(x.props.children)]:[];
const text=x=>Array.isArray(x)?x.map(text).join(''):x&&typeof x==='object'&&'type'in x?text(x.props.children):typeof x==='string'||typeof x==='number'?String(x):'';
function pick(x,pred,label){const a=nodes(x).filter(pred);assert.equal(a.length,1,label);return a[0];}
const clone=x=>structuredClone(x);
function normal(x){
 if(x===undefined)return {$undefined:true};
 if(typeof x==='number'&&!Number.isFinite(x))return {$number:String(x)};
 if(Array.isArray(x))return x.map(normal);
 if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,normal(x[k])]));
 return x;
}
const hash=x=>createHash('sha256').update(JSON.stringify(normal(x))).digest('hex');
function registry(){const a=new Map();return {id(x){const h=hash(x);if(a.has(h))assert.deepEqual(a.get(h),normal(x));else a.set(h,normal(x));return h;},rows(){return [...a].sort((x,y)=>x[0].localeCompare(y[0]));}};}
const stamp='2027-01-03T00:00:00.000Z',nextStamp='2027-01-03T01:00:00.000Z';
const FRONT='/samples/qa-front.png',BACK='/samples/qa-back.png',AUTH='/samples/qa-authority.png',COLOR='/samples/qa-color.png',FIRST='/samples/qa-first-back.png';
const fp={x:.18,y:.22,width:.48,height:.52,rotation:0},bp={x:.08,y:.13,width:.84,height:.72,rotation:0};
const baseDefault={x:.2,y:.2,width:.6,height:.6,rotation:0};
const stores=[{id:'qa-store',name:'QA store'}],storeId='qa-store';
const S=[false,false,true],ALL=[true,true,true],PS=[false,true,true],PRICE=[false,true,false],PALETTE=[true,false,false],NONE=[false,false,false];
const cases=[];
const row=(name,opts,old,desired=old)=>cases.push({name,flags:S,status:'draft',...opts,old,desired,bad:!isDeepStrictEqual(old,desired)});
const keep='retain',blank='blank',back='backFlat',front='frontFlat',defaultFront='defaultFront',wrapBlank='wrapBlank';
row('selected-back-surface-only',{},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-all-groups',{flags:ALL,priceChange:true,colorChange:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-price-and-surface',{flags:PS,priceChange:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-narrowed',{narrow:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-no-url',{noUrl:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-no-placement',{noPlacement:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-empty-no-placement',{emptyUrl:true,noPlacement:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-nonfirst-back',{topology:'multi'},[['front',keep],['back',keep],['back-extra',blank]],[['front',keep],['back',keep],['back-extra',back]]);
row('selected-sole-back',{topology:'sole'},[['back',defaultFront]],[['back',back]]);
row('both-layouts-missing-selected-back',{missingFront:true},[['front',defaultFront],['back',blank]],[['front',defaultFront],['back',back]]);
row('selected-back-ready',{status:'ready',postStatus:'draft'},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-synced',{status:'synced'},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('selected-back-transport-error',{reject:true},[['front',keep],['back',blank]],[['front',keep],['back',back]]);
row('authoritative-layer-and-color',{authority:'layer'},[['front',keep],['back',keep]]);
row('authoritative-empty',{authority:'empty'},[['front',keep],['back',keep]]);
row('selected-front-missing',{selected:'front',missingFront:true,authority:'plain'},[['front',front],['back',keep]]);
row('unselected-back-missing',{selected:'front'},[['front',keep],['back',blank]]);
row('back-removed',{change:'remove'},[['front',keep]]);
row('back-renamed-id',{change:'id'},[['front',keep],['new-back',blank]]);
row('cross-kind',{change:'kind'},[['front',keep],['back',blank]]);
row('back-now-dual',{change:'dual'},[['front',keep],['back',blank]]);
row('back-now-wrap',{change:'wrap'},[['front',keep],['back',wrapBlank]]);
row('price-only-missing-back',{flags:PRICE,priceChange:true},null);
row('palette-only-missing-back',{flags:PALETTE,colorChange:true},null);
row('none-selected',{flags:NONE},null);
row('calendar-retained',{calendar:true},'calendar');
assert.equal(cases.length,26);
function fixture(c){
 const kind=c.calendar?'calendar':'tshirt',type=createProductType(kind,'type-'+c.name,'QA product type');
 type.createdAt=stamp;type.updatedAt=stamp;type.revision=7;
 if(c.calendar)type.calendarYear=2028;
 type.colors=type.colors.slice(0,2);type.sizes=type.sizes.slice(0,2).map((s,i)=>({...s,price:20+2*i,cost:5+i}));
 type.combinations=type.colors.flatMap(color=>type.sizes.map(size=>({colorId:color.id,sizeId:size.id,enabled:true})));
 if(c.topology==='multi')type.surfaces.push({...clone(type.surfaces.find(s=>s.id==='back')),id:'back-extra',name:'Back extra'});
 if(c.topology==='sole')type.surfaces=type.surfaces.filter(s=>s.id==='back');
 validateProductType(type);
 const p=createCatalogProduct(type,{id:'design-'+c.name,title:'QA',imageUrl:FRONT,createdAt:stamp},{id:'product-'+c.name,batchId:'qa-batch'});
 Object.assign(p,{title:'QA '+c.name,createdAt:stamp,revision:19,status:c.status,tags:['QA','Tiếng Việt'],description:'Dữ liệu QA',descriptionHtml:'<p>Dữ liệu QA</p>'});
 p.catalog.variants=p.catalog.variants.map((v,i)=>({...v,...(i===1?{price:47,priceOverride:true}:i===2?{enabled:false,priceOverride:false}:{})}));
 p.storeOverrides={[storeId]:{currency:type.currency,title:'QA override',description:'QA mô tả',prices:{[p.catalog.variants[0].id]:31,[p.catalog.variants[1].id]:49}}};
 if(c.calendar)p.catalog.selectedSurfaceId=type.surfaces.find(s=>s.pageRole==='month'&&s.month===5).id;
 else{
  p.artworkUrl=FRONT;p.placement=clone(fp);p.backArtworkUrl=c.emptyUrl?'':BACK;p.backPlacement=clone(bp);
  if(c.noUrl)delete p.backArtworkUrl;if(c.noPlacement)delete p.backPlacement;
  const selected=c.selected??(c.topology==='multi'?'back-extra':'back');p.catalog.selectedSurfaceId=selected;
  p.catalog.layouts=p.catalog.layouts.flatMap(l=>{
   if(l.surfaceId==='front')return c.missingFront?[]:[{...l,artworkUrl:FRONT,placement:clone(fp)}];
   if(l.surfaceId==='back-extra')return [];
   assert.equal(l.surfaceId,'back');
   if(c.topology==='multi')return [{...l,artworkUrl:FIRST,designId:'qa-first-back-design',placement:{x:.22,y:.24,width:.4,height:.44,rotation:0}}];
   if(!c.authority)return [];
   if(c.authority==='empty')return [{...l,artworkUrl:'',designId:'qa-empty-back-design',placement:clone(bp)}];
   if(c.authority==='layer')return [{...l,artworkUrl:AUTH,designId:'qa-back-design',placement:clone(bp),colorArtworks:{[type.colors[1].id]:COLOR},layers:[{type:'image',id:'qa-back-layer',src:AUTH,designId:'qa-back-design',name:'QA authoritative layer',visible:true,locked:false,x:.25,y:.27,width:.35,height:.39,rotation:0}]}];
   return [{...l,artworkUrl:AUTH,designId:'qa-back-design',placement:clone(bp)}];
  });
 }
 assert.strictEqual(validateCatalogProduct(p),p);assert.strictEqual(validateStoreOverrides(p,stores.map(x=>x.id)),p);assert.equal(hasCatalogSnapshot(p),true);
 const target=clone(type);target.revision=8;target.updatedAt=nextStamp;
 if(c.priceChange){target.sizes=target.sizes.map((s,i)=>({...s,price:27+i,cost:7+i}));target.combinations=target.combinations.map((g,i)=>i===0?{...g,price:33,cost:8}:g);}
 if(c.colorChange)target.colors=target.colors.map((x,i)=>i===0?{...x,name:'QA renamed',hex:'#778899'}:x);
 if(c.change==='remove')target.surfaces=target.surfaces.filter(s=>s.id!=='back');
 if(c.change==='id')target.surfaces=target.surfaces.map(s=>s.id==='back'?{...s,id:'new-back'}:s);
 if(c.change==='kind'){target.kind='hoodie';target.templateKind='hoodie';}
 if(c.change==='dual')target.surfaces=target.surfaces.map(s=>s.id==='back'?{...s,views:['front','back']}:s);
 if(c.change==='wrap')target.surfaces=target.surfaces.map(s=>s.id==='back'?{...s,kind:'wrap'}:s);
 if(c.narrow){target.surfaces=target.surfaces.map(s=>s.id==='back'?{...s,safeInsetMm:40}:s);target.sizes[1].surfaceOverrides={back:{widthMm:220,heightMm:350}};}
 validateProductType(target);return {p,target};
}
function priceLine(type){
 const values=type.combinations.filter(x=>x.enabled).map(x=>x.price??type.sizes.find(s=>s.id===x.sizeId).price);
 const amounts=[Math.min(...values),Math.max(...values)],f=x=>new Intl.NumberFormat('vi-VN',{style:'currency',currency:type.currency,maximumFractionDigits:type.currency==='VND'?0:2}).format(x);
 return amounts[0]===amounts[1]?f(amounts[0]):f(amounts[0])+' - '+f(amounts[1]);
}
const optionsLine=t=>t.colors.length+' màu · '+t.sizes.length+' '+t.sizeLabel.toLowerCase(),surfaceLine=t=>t.surfaces.map(s=>s.name+' '+s.widthMm+'×'+s.heightMm+' mm').join(' · ');
function viewExpected(c,p,target){
 const current=p.catalog.typeSnapshot;const [palette,prices,surfaces]=c.flags;
 return {title:'Cập nhật từ Product Type',width:760,revisions:['Revision '+p.catalog.typeRevision,'Revision '+target.revision],groups:[
  {id:'palette',label:'Palette & option',checked:palette,before:optionsLine(current),after:optionsLine(target)},
  {id:'prices',label:'Giá mặc định',checked:prices,before:priceLine(current),after:priceLine(target)},
  {id:'surfaces',label:'Vùng in',checked:surfaces,before:surfaceLine(current),after:surfaceLine(target)}],
  errors:[],foreign:0,applyDisabled:!c.flags.some(Boolean),applyText:'Áp dụng mục đã chọn',cancelDisabled:false};
}
// Explicit layout seeds are specified independently for every old/desired topology.
function modelExpected(c,p,target,desired){
 const current=p.catalog.typeSnapshot,[palette,prices,surfaces]=c.flags;
 let snapshot=clone(current);
 if(palette){
  snapshot.colors=clone(target.colors);snapshot.sizeLabel=target.sizeLabel;
  snapshot.sizes=target.sizes.map(x=>{const s=current.sizes.find(y=>y.id===x.id);return {id:x.id,name:x.name,cost:s.cost,price:s.price,...(s.surfaceOverrides?{surfaceOverrides:clone(s.surfaceOverrides)}:{})};});
  snapshot.combinations=target.combinations.map(x=>{const s=current.combinations.find(y=>y.colorId===x.colorId&&y.sizeId===x.sizeId);return {colorId:x.colorId,sizeId:x.sizeId,enabled:x.enabled,...(Object.hasOwn(s,'cost')?{cost:s.cost}:{}),...(Object.hasOwn(s,'price')?{price:s.price}:{})};});
 }
 if(prices){
  snapshot.currency=target.currency;
  snapshot.sizes=snapshot.sizes.map(x=>({...x,cost:target.sizes.find(s=>s.id===x.id).cost,price:target.sizes.find(s=>s.id===x.id).price}));
  snapshot.combinations=snapshot.combinations.map(x=>{
   const s=target.combinations.find(q=>q.colorId===x.colorId&&q.sizeId===x.sizeId),out={colorId:x.colorId,sizeId:x.sizeId,enabled:x.enabled};
   if(Object.hasOwn(s,'cost'))out.cost=s.cost;if(Object.hasOwn(s,'price'))out.price=s.price;return out;
  });
 }
 if(surfaces){
  snapshot.sizes=snapshot.sizes.map(x=>({...x,surfaceOverrides:target.sizes.find(s=>s.id===x.id).surfaceOverrides?clone(target.sizes.find(s=>s.id===x.id).surfaceOverrides):undefined}));
  Object.assign(snapshot,{kind:target.kind,templateKind:target.templateKind,calendarYear:c.calendar?current.calendarYear:undefined,surfaces:clone(target.surfaces),templateRevision:target.templateRevision,templateAssetRevision:target.templateAssetRevision,defaultBackground:target.defaultBackground});
 }
 const revision=c.flags.every(Boolean)?target.revision:p.catalog.typeRevision;snapshot.revision=revision;snapshot.updatedAt=revision===target.revision?target.updatedAt:current.updatedAt;
 const variants=p.catalog.variants.map(v=>{
  const out=clone(v);
  if(palette){const color=target.colors.find(x=>x.id===v.colorId),size=target.sizes.find(x=>x.id===v.sizeId);Object.assign(out,{colorName:color.name,colorHex:color.hex,sizeName:size.name});}
  if(prices){const size=target.sizes.find(s=>s.id===v.sizeId),comb=target.combinations.find(x=>x.colorId===v.colorId&&x.sizeId===v.sizeId);out.cost=Object.hasOwn(comb,'cost')?comb.cost??null:size.cost;if(!v.priceOverride)out.price=comb.price??size.price;}
  return out;
 });
 let layouts=clone(p.catalog.layouts),adjusted=0;
 if(surfaces){
  const recipe=desired?c.desired:c.old;
  const chosen=recipe==='calendar'?target.surfaces.map(s=>[s.id,keep]):recipe;
  assert.deepEqual(chosen.map(x=>x[0]),target.surfaces.map(s=>s.id));
  layouts=chosen.map(([id,seed])=>{
   const surface=target.surfaces.find(s=>s.id===id);
   if(seed===keep){const l=p.catalog.layouts.find(s=>s.surfaceId===id);assert.ok(l);return clone(l);}
   if(seed===front)return {surfaceId:id,artworkUrl:p.artworkUrl,designId:p.designId,placement:clone(p.placement)};
   if(seed===back)return {surfaceId:id,artworkUrl:p.backArtworkUrl??'',placement:clone(p.backPlacement??p.placement)};
   assert.ok([blank,defaultFront,wrapBlank].includes(seed));
   return {surfaceId:id,artworkUrl:seed===defaultFront?p.artworkUrl:'',designId:p.designId,placement:constrainSurfacePlacement(baseDefault,surface),...(seed===wrapBlank?{mode:'single'}:{})};
  });
  const sizeIds=[...new Set(variants.map(v=>v.sizeId))],layerSizeIds=[...new Set(variants.filter(v=>v.enabled).map(v=>v.sizeId))];
  layouts=layouts.map(l=>{
   const surface=snapshot.surfaces.find(s=>s.id===l.surfaceId),resolve=id=>({...surface,...snapshot.sizes.find(s=>s.id===id).surfaceOverrides?.[surface.id]});
   let placement=clone(l.placement),secondaryPlacement=l.secondaryPlacement?clone(l.secondaryPlacement):undefined;
   for(const id of sizeIds){placement=constrainSurfacePlacement(placement,resolve(id));if(secondaryPlacement)secondaryPlacement=constrainSurfacePlacement(secondaryPlacement,resolve(id));}
   const layers=l.layers?.map(layer=>fitLayerToSurfaces(layer,layerSizeIds.map(resolve)));
   const after={...l,placement,...(secondaryPlacement?{secondaryPlacement}:{}),...(layers?{layers}:{})};
   const coordinates=x=>({placement:x.placement,secondaryPlacement:x.secondaryPlacement,layers:x.layers});
   if(JSON.stringify(coordinates(l))!==JSON.stringify(coordinates(after)))adjusted++;
   return after;
  });
 }
 const oldSelected=p.catalog.selectedSurfaceId;
 const selectedSurfaceId=snapshot.surfaces.some(x=>x.id===oldSelected)?oldSelected:snapshot.surfaces[0].id;
 const variant=variants.find(v=>v.enabled&&v.colorId===p.catalog.selectedColorId&&v.sizeId===p.catalog.selectedSizeId);assert.ok(variant);
 const catalog={...p.catalog,typeRevision:revision,typeSnapshot:snapshot,variants,layouts,selectedSurfaceId,selectedColorId:variant.colorId,selectedSizeId:variant.sizeId};
 // Existing first-view/top-level sync applies to the newly declared layouts. In
 // particular the selected second back and sole-back cases need not mirror the
 // selected layer in the top-level back field.
 const selectedFront=snapshot.surfaces.find(s=>s.id===selectedSurfaceId&&s.views.includes('front'));
 const fs=resolvePrintSurface(catalog,'front',selectedFront?.id)??snapshot.surfaces[0];
 const bs=resolvePrintSurface(catalog,'back');
 const fl=layouts.find(l=>l.surfaceId===fs?.id),bl=bs&&bs.id!==fs?.id?layouts.find(l=>l.surfaceId===bs.id):undefined;
 const next={...p,kind:snapshot.kind,storeOverrides:clone(p.storeOverrides),color:variant.colorHex,price:Math.min(...variants.filter(v=>v.enabled).map(v=>v.price)),sizes:[...new Set(variants.map(v=>v.sizeName))],catalog,
  artworkUrl:fl?.artworkUrl??p.artworkUrl,designId:fl?.designId??p.designId,placement:fl?.placement??p.placement,
  backArtworkUrl:bl?.artworkUrl,backPlacement:bl?.placement,...(fs?{exportWidth:Math.round(fs.widthMm*fs.dpi/25.4),exportHeight:Math.round(fs.heightMm*fs.dpi/25.4)}:{})};
 delete next.templateAssetRevision;
 if(c.postStatus)next.status=c.postStatus;
 validateCatalogProduct(next);validateStoreOverrides(next,stores.map(s=>s.id));
 return {next,adjusted};
}
function sideExpected(p){
 const s=p.catalog.typeSnapshot.surfaces.find(s=>s.id===p.catalog.selectedSurfaceId);
 assert.ok(s);
 const useBack=s.views.includes('back')&&!s.views.includes('front');
 const layout=p.catalog.layouts.find(l=>l.surfaceId===s.id)??{surfaceId:s.id,artworkUrl:useBack?p.backArtworkUrl??'':p.artworkUrl,designId:useBack?undefined:p.designId,placement:useBack?p.backPlacement??p.placement:p.placement,mode:s.kind==='wrap'?'single':undefined};
 return {surfaceId:s.id,view:useBack?'back':'front',url:useBack?p.backArtworkUrl??'':p.artworkUrl,placement:useBack?p.backPlacement??p.placement:p.placement,layout};
}
function actualSide(p){
 const card=cardProps(p),id=p.catalog.selectedSurfaceId;
 assert.strictEqual(card.catalog,p.catalog);assert.equal(card.surfaceId,id);
 return {surfaceId:id,view:card.view,url:card.artworkUrl,placement:card.placement,layout:getSurfaceLayout(p.catalog,id,p)};
}
function expected(c,p,target,desired,reg){
 const events=[],saved=[],accepted=[],notices=[],view=viewExpected(c,p,target);
 for(let i=0;i<3;i++)if(!c.flags[i])events.push([['palette','prices','surfaces'][i],false]);
 let next=null,adjusted=0;
 if(!view.applyDisabled){
  ({next,adjusted}=modelExpected(c,p,target,desired));const h=reg.id(next);saved.push({collection:'products',model:h});events.push(['busy',true],['save',h]);
  if(c.reject){const n=['QA transport rejection',{error:true}];events.push(['notify',n],['busy',false]);notices.push(n);}
  else{
   accepted.push(h);const revision=next.catalog.typeRevision,n=['Đã áp dụng các nhóm đã chọn từ revision '+target.revision+' cho “'+p.title+'”'+(revision<target.revision?'; các nhóm bỏ qua vẫn chờ cập nhật':'')+(adjusted?' và căn lại '+adjusted+' layout theo vùng an toàn':'')+'.',null];
   notices.push(n);events.push(['notify',n],['updating',null],['refresh'],['busy',false]);
  }
 }
 return {view,events,saved,accepted,notices,sourceUnchanged:true,selectedBefore:sideExpected(p),selectedAfter:next?sideExpected(next):null,model:next?reg.id(next):null,modelObject:next};
}
async function actual(c,p,target,reg){
 const before=clone(p),targetBefore=clone(target),events=[],saved=[],accepted=[],notices=[],models=[];
 let palette=true,prices=true,surfaces=true,busy=false,storePrices={},cursor=0,tree;
 const studio={state:{stores,mockups:[]},notify:(message,opts)=>{const n=[message,opts??null];notices.push(n);events.push(['notify',n]);},refresh:async()=>{events.push(['refresh']);},openEditor:()=>assert.fail('unrelated editor action')};
 const setUpdating=v=>events.push(['updating',v]),onSaved=compile('',onSavedCode,{studio,setUpdating}),onClose=compile('',onCloseCode,{setUpdating});
 const useState=init=>{
  const i=cursor++;if(i<3){assert.equal(init,true);const flag=['palette','prices','surfaces'][i],get=[palette,prices,surfaces][i];return [get,value=>{if(i===0)palette=value;if(i===1)prices=value;if(i===2)surfaces=value;events.push([flag,value]);}];}
  if(i===3){assert.equal(init,false);return [busy,v=>{busy=v;events.push(['busy',v]);}];}
  assert.equal(i,4);assert.deepEqual(init,{});return [storePrices,v=>{storePrices=typeof v==='function'?v(storePrices):v;events.push(['storePrices',storePrices]);}];
 };
 const saveRecord=async(collection,x)=>{
  assert.equal(collection,'products');assert.notStrictEqual(p,x);assert.equal(x.revision,p.revision);
  assert.strictEqual(validateCatalogProduct(x),x);assert.strictEqual(validateStoreOverrides(x,stores.map(s=>s.id)),x);
  const h=reg.id(x);saved.push({collection,model:h});models.push(x);events.push(['save',h]);
  if(c.reject)throw Error('QA transport rejection');accepted.push(h);return x;
 };
 const render=compile(modalCode,'UpdateTypeModal',{React,Modal,RefreshCw,useStudio:()=>studio,useState,variantSku,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION,CURRENT_MOCKUP_RECIPE_REVISION,catalogVisualState,countCurrentApprovedMockups,createCalendarLayers,normalizeCalendarYear,constrainSurfacePlacement,fitLayerToSurfaces,resolvePrintSurface,validateCatalogProduct,validateStoreOverrides,saveRecord});
 const draw=()=>{
  cursor=0;tree=render({product:p,latest:target,onClose,onSaved});assert.equal(cursor,5);assert.equal(tree.type,Modal);assert.strictEqual(tree.props.onClose,onClose);
  const impact=pick(tree,x=>x.props.className==='pc-impact','actual scope table'),groups=nodes(impact).filter(x=>x.type==='label');
  assert.equal(groups.length,3);
  const apply=pick(tree,x=>x.type==='button'&&x.props.className==='button primary','actual apply');
  const cancel=pick(tree,x=>x.type==='button'&&x.props.className==='button','actual cancel');
  const rev=pick(tree,x=>x.props.className==='pc-revision-head','actual revision header');
  return {groups,apply,view:{title:tree.props.title,width:tree.props.width,revisions:nodes(rev).filter(x=>x.type==='strong').map(text),groups:groups.map(g=>({id:g.props.key,label:text(pick(g,x=>x.type==='strong','label')),checked:pick(g,x=>x.type==='input','checkbox').props.checked,before:text(pick(g,x=>x.type==='span','before')),after:text(pick(g,x=>x.type==='b','after'))})),
   errors:nodes(tree).filter(x=>x.props.className==='inline-error').map(text),foreign:nodes(tree).filter(x=>x.props.className==='pc-foreign-prices').length,applyDisabled:apply.props.disabled,applyText:text(apply),cancelDisabled:cancel.props.disabled}};
 };
 let r=draw();assert.ok(r.groups.every(g=>pick(g,x=>x.type==='input','initial checkbox').props.checked));
 for(let i=0;i<3;i++)if(!c.flags[i]){pick(r.groups[i],x=>x.type==='input','actual group checkbox').props.onChange({target:{checked:false}});r=draw();}
 assert.deepEqual([palette,prices,surfaces],c.flags);
 const beforeSide=actualSide(p),view=r.view;
 if(!r.apply.props.disabled)assert.equal(r.apply.props.onClick(),undefined);
 // Disabled control is deliberately not dispatched, as a disabled button would
 // not fire a user activation. Await only immediate synthetic save promises.
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(p,before,'product input immutable');assert.deepEqual(target,targetBefore,'target input immutable');assert.equal(busy,false);
 assert.ok(models.length<=1);const next=models[0]??null;
 return {view,events,saved,accepted,notices,sourceUnchanged:true,selectedBefore:beforeSide,selectedAfter:next?actualSide(next):null,model:next?reg.id(next):null,modelObject:next};
}
for(const c of cases)test('selected back type update '+c.name,async()=>{
 const {p,target}=fixture(c),reg=registry(),sourceHash=reg.id(p),targetHash=reg.id(target);
 const old=expected(c,p,target,false,reg),desired=expected(c,p,target,true,reg),got=await actual(c,p,target,reg);
 if(!c.bad)assert.deepEqual(old,desired,'literal expected control');
 const matchesOld=isDeepStrictEqual(got,old),matchesDesired=isDeepStrictEqual(got,desired);
 if(!matchesOld&&!matchesDesired)assert.fail('unplanned whole result '+c.name+' '+JSON.stringify(normal({got:{...got,modelObject:undefined},old:{...old,modelObject:undefined},desired:{...desired,modelObject:undefined}})));
 const summarize=({modelObject,...x})=>x;
 console.log('BACK_UPDATE_PROOF '+JSON.stringify(normal({name:c.name,bad:c.bad,case:c,sourceHash,targetHash,models:reg.rows(),old:summarize(old),desired:summarize(desired),actual:summarize(got)})));
 assert.equal(matchesDesired,true,'selected layoutless flat back must preserve its stored artwork/placement: '+c.name);
});
