import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {createProductType,createCatalogProduct,validateProductType,validateCatalogProduct,mockupCompositor,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {calendarPageOrder,calendarDates} from '../shared/calendar.mjs';
import {syncShopifyProduct} from '../server/shopify.mjs';

const design={id:'hard-design',title:'Hard product',imageUrl:'/assets/design',createdAt:'2026-10-02T00:00:00Z',tags:[]};
const makeProduct=kind=>createCatalogProduct(createProductType(kind,`type-${kind}`),design,{id:`hard-${kind}`});

test('calendar catalog validates year, exactly thirteen pages and semantic metadata',()=>{
 const type=createProductType('calendar','calendar-contract');
 type.calendarYear=2028;
 assert.equal(validateProductType(type),type);
 const product=createCatalogProduct(type,design,{id:'calendar-contract-product'});
 assert.equal(validateCatalogProduct(product),product);
 assert.deepEqual(calendarPageOrder(type.surfaces).map(surface=>surface.month??0),Array.from({length:13},(_,index)=>index));
 for(const mutate of [
  copy=>{copy.calendarYear=2028.5;},copy=>{copy.calendarYear=1899;},copy=>{copy.calendarYear=10000;},
  copy=>{copy.surfaces.pop();},copy=>{copy.surfaces[2].month=1;},copy=>{copy.surfaces[1].month=13;},
  copy=>{copy.surfaces[0].month=1;},copy=>{copy.surfaces[2].pageRole='cover';},
  copy=>{copy.surfaces[2].views=['front','back'];},copy=>{copy.surfaces[2].kind='wrap';},
 ]) {
  const invalid=structuredClone(type);mutate(invalid);assert.throws(()=>validateProductType(invalid),/calendar|Calendar/);
 }
 const other=createProductType('backpack','metadata-wrong-kind');
 other.calendarYear=2028;assert.throws(()=>validateProductType(other),/Calendar metadata/);
 const missing=structuredClone(product);missing.catalog.layouts.pop();
 assert.throws(()=>validateCatalogProduct(missing),/layout|Layout/);
});

test('actual ProductTypes duplication randomizes surface IDs while retaining calendar order and dates',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-07T12:00:00.000Z')});
 const {createServer}=await import('vite');
 // Expose the existing UI action to the test loader without changing its production module or reimplementing it.
 const cache=await mkdtemp(join(tmpdir(),'pod-hard-catalog-vite-'));t.after(()=>rm(cache,{recursive:true,force:true}));
 const server=await createServer({configFile:false,cacheDir:cache,server:{middlewareMode:true,strictPort:false,watch:null,hmr:false,ws:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},plugins:[{name:'test-product-type-duplicate',enforce:'pre',transform(code,id){if(id.endsWith('/src/pages/ProductTypes.tsx'))return `${code}\nexport {duplicateOf,InfoTab};`;}}]});
 try {
  const {duplicateOf,InfoTab}=await server.ssrLoadModule('/src/pages/ProductTypes.tsx');
  const original=createProductType('calendar','original-calendar');original.calendarYear=2028;
  const before=JSON.stringify(original);
  const duplicate=duplicateOf(original);
  assert.equal(JSON.stringify(original),before);
  assert.equal(duplicate.calendarYear,2028);
  assert.ok(duplicate.surfaces.every(surface=>!original.surfaces.some(old=>old.id===surface.id)));
  duplicate.revision=1;duplicate.status='ready';
  assert.doesNotThrow(()=>validateProductType(duplicate));
  const product=createCatalogProduct(duplicate,design,{id:'duplicated-calendar'});
  const pages=calendarPageOrder(product.catalog.typeSnapshot.surfaces);
  assert.deepEqual(pages.map(surface=>surface.month??0),Array.from({length:13},(_,index)=>index));
  for(const page of pages.filter(surface=>surface.pageRole==='month')) {
   const dates=product.catalog.layouts.find(layout=>layout.surfaceId===page.id).layers.filter(layer=>layer.id.startsWith('calendar-date-'));
   assert.equal(dates.length,calendarDates(2028,page.month).length);
   assert.deepEqual(dates.map(layer=>Number(layer.text)),calendarDates(2028,page.month).map(date=>date.day));
  }
  assert.equal(product.catalog.layouts.find(layout=>layout.surfaceId===pages[2].id).layers.filter(layer=>layer.id.startsWith('calendar-date-')).length,29);
  const findKindSelect=node=> {
   if(!node||typeof node!=='object')return undefined;
   if(node.type==='select'&&node.props.value===changing.kind)return node;
   for(const child of [node.props?.children].flat(Infinity)) {const found=findKindSelect(child);if(found)return found;}
  };
  let changing=createProductType('poster','kind-change');
  changing.templateRevision='canvas-v1';
  changing.sizes[0].surfaceOverrides={[changing.surfaces[0].id]:{widthMm:100,heightMm:100}};
  for(const kind of ['calendar','backpack']) {
   const element=InfoTab({draft:changing,issues:[],update(recipe){changing=recipe(changing);},notify(){}});
   const select=findKindSelect(element);
   assert.ok(select,'the actual group selector exists');
   select.props.onChange({target:{value:kind}});
   assert.equal(changing.kind,kind);assert.equal(changing.templateKind,kind);
   assert.equal(changing.templateRevision,'native-alpha-v4');
   assert.ok(changing.sizes.every(size=>size.surfaceOverrides==null));
   assert.deepEqual(changing.surfaces,createProductType(kind).surfaces);
   assert.equal(changing.calendarYear,kind==='calendar'?2027:undefined);
   assert.doesNotThrow(()=>validateProductType(changing));
  }

 } finally {await server.close();}
});

function storageFor(records) {
 const values=new Map(Object.entries(records));
 return {
  async get(collection,id){return values.get(`${collection}:${id}`)??null;},
  async list(collection){return [...values].filter(([key])=>key.startsWith(`${collection}:`)).map(([,value])=>value);},
  async upsert(collection,value){values.set(`${collection}:${value.id}`,value);return value;},
  async getSecret(kind,id){return values.get(`secret:${kind}:${id}`)??null;},
  async assetById(id){return values.get(`asset:${id}`)??null;},
 };
}

async function checkApprovedVisual(t,snapshot,current,surfaceId,expectStale,recordedCompositor=MOCKUP_COMPOSITOR) {
 const directory=await mkdtemp(join(tmpdir(),'pod-hard-catalog-'));
 const path=join(directory,'approved.webp');
 await sharp({create:{width:2,height:2,channels:4,background:'#ffffff'}}).webp().toFile(path);
 const nativeFetch=globalThis.fetch;
 const records={
  'secret:store:hard-store':'fixture-token',
  'asset:a55':{id:'a55',name:'approved.webp',mimeType:'image/webp',path},
  'mockups:hard-approved':{id:'hard-approved',productId:current.id,imageUrl:'/assets/a55',status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',surfaceId,compositor:recordedCompositor,projection:MOCKUP_PROJECTION,product:structuredClone(snapshot)}},
 };
 const product={...structuredClone(current),status:'ready',mockupIds:['hard-approved']};
 let requests=0;
 globalThis.fetch=async()=>{requests++;throw new Error('approved-visual-passed-transport-stop');};
 try {
  await assert.rejects(syncShopifyProduct({id:'hard-store',domain:'fixture.myshopify.com'},product,storageFor(records)),error=>expectStale
   ? error.status===400&&/older visual layout/.test(error.message)
   : /approved-visual-passed-transport-stop/.test(error.message));
  assert.equal(requests,expectStale?0:1,'stale media must fail before transport; matching media reaches the currency read');
 } finally {globalThis.fetch=nativeFetch;await rm(directory,{recursive:true,force:true});}
}

test('approved calendar recipe scopes its visual fingerprint to the recorded page',async t=>{
 const snapshot=makeProduct('calendar');
 const selected=snapshot.catalog.typeSnapshot.surfaces.find(surface=>surface.month===2);
 snapshot.catalog.selectedSurfaceId=selected.id;
 assert.equal(mockupCompositor(snapshot,MOCKUP_COMPOSITOR,'front',selected.id),MOCKUP_COMPOSITOR);
 const otherPage=structuredClone(snapshot);
 otherPage.catalog.layouts.find(layout=>layout.surfaceId!==selected.id).layers.find(layer=>layer.type==='text').text='Other page changed';
 otherPage.catalog.selectedSurfaceId=otherPage.catalog.typeSnapshot.surfaces.find(surface=>surface.id!==selected.id).id;
 assert.equal(mockupCompositor(otherPage,MOCKUP_COMPOSITOR,'front',selected.id),MOCKUP_COMPOSITOR);
 await checkApprovedVisual(t,snapshot,otherPage,selected.id,false);
 const selectedPage=structuredClone(snapshot);
 selectedPage.catalog.layouts.find(layout=>layout.surfaceId===selected.id).layers.find(layer=>layer.id==='calendar-date-1').color='#ff0000';
 // An automatic contrast layer ignores its stored manual color until the user opts out.
 await checkApprovedVisual(t,snapshot,selectedPage,selected.id,false);
 selectedPage.catalog.layouts.find(layout=>layout.surfaceId===selected.id).layers.find(layer=>layer.id==='calendar-date-1').autoContrast=false;
 await checkApprovedVisual(t,snapshot,selectedPage,selected.id,true);
});

test('approved backpack front recipe includes the pocket even when the main panel is selected',async t=>{
 const snapshot=makeProduct('backpack');
 const main=snapshot.catalog.typeSnapshot.surfaces.find(surface=>surface.id==='main-panel');
 snapshot.catalog.selectedSurfaceId=main.id;
 await checkApprovedVisual(t,snapshot,snapshot,main.id,false);
 const edited=structuredClone(snapshot);
 edited.catalog.layouts.find(layout=>layout.surfaceId==='front-pocket').artworkUrl='/assets/changed-pocket';
 await checkApprovedVisual(t,snapshot,edited,main.id,true);
});

test('actual product type update retains calendar pages by semantic month and validates kind transitions',async t=>{
 const {createServer}=await import('vite');
 const {createElement}=await import('react');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const cache=await mkdtemp(join(tmpdir(),'pod-hard-catalog-vite-'));t.after(()=>rm(cache,{recursive:true,force:true}));
 const server=await createServer({configFile:false,cacheDir:cache,server:{middlewareMode:true,strictPort:false,watch:null,hmr:false,ws:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},plugins:[{name:'test-capture-type-update',enforce:'pre',transform(code,id){if(id.endsWith('/src/pages/Products.tsx'))return `${code}\nexport function TestUpdateTypeModal(props) {const element=UpdateTypeModal(props); props.capture(element); return null;}`;}}]});
 const nativeFetch=globalThis.fetch;
 try {
  const {TestUpdateTypeModal}=await server.ssrLoadModule('/src/pages/Products.tsx');
  const {StudioContext}=await server.ssrLoadModule('/src/studio.tsx');
  const applyUpdate=async(product,target)=>{
   let element,saved;
   let resolve,reject;
   const completion=new Promise((yes,no)=>{resolve=yes;reject=no;});
   const studio={state:{stores:[]},notify(message,options){if(options?.error)reject(new Error(message));}};
   globalThis.fetch=async(url,options)=>{
    assert.equal(url,'/api/records/products');
    saved=JSON.parse(options.body);
    assert.equal(validateCatalogProduct(saved),saved);
    return Response.json(saved);
   };
   renderToStaticMarkup(createElement(StudioContext.Provider,{value:studio},createElement(TestUpdateTypeModal,{product,latest:target,onClose(){},onSaved(){resolve();},capture(value){element=value;}})));
   const findApply=node=>{
    if(!node||typeof node!=='object')return undefined;
    if(node.type==='button'&&node.props.children==='Áp dụng mục đã chọn')return node;
    for(const child of [node.props?.children].flat(Infinity)) {const found=findApply(child);if(found)return found;}
   };
   const button=findApply(element);assert.ok(button);assert.equal(button.props.disabled,false);
   button.props.onClick();
   await completion;
   assert.ok(saved);
   return saved;
  };
  const current=makeProduct('calendar');
  current.catalog.typeSnapshot.calendarYear=2028;
  const {updateCalendarYear}=await import('../shared/calendar.mjs');
  current.catalog=updateCalendarYear(current.catalog,2028,current.artworkUrl,current.designId);
  for(const page of current.catalog.typeSnapshot.surfaces) {
   const layout=current.catalog.layouts.find(item=>item.surfaceId===page.id);
   const key=page.pageRole==='cover'?'cover':`month-${page.month}`;
   layout.artworkUrl=`/assets/custom-${key}`;
   layout.layers.find(layer=>layer.type==='image').src=layout.artworkUrl;
   layout.layers.push({...layout.layers.find(layer=>layer.type==='text'),id:`user-overlay-${key}`,text:`Custom ${key}`,locked:false});
  }
  current.catalog.selectedSurfaceId=current.catalog.typeSnapshot.surfaces[12].id;
  const original=JSON.stringify(current);
  const randomTarget=structuredClone(current.catalog.typeSnapshot);randomTarget.revision++;
  randomTarget.calendarYear=2027;
  randomTarget.surfaces=randomTarget.surfaces.map((page,index)=>({...page,id:`random-page-${index}`}));
  const revised=await applyUpdate(current,randomTarget);
  assert.equal(JSON.stringify(current),original);
  assert.equal(revised.catalog.typeSnapshot.calendarYear,2028);
  assert.equal(revised.catalog.selectedSurfaceId,randomTarget.surfaces.find(page=>page.pageRole==='month'&&page.month===12).id);
  assert.equal(revised.catalog.typeSnapshot.surfaces.find(page=>page.id===revised.catalog.selectedSurfaceId).month,12);
  for(const page of revised.catalog.typeSnapshot.surfaces) {
   const key=page.pageRole==='cover'?'cover':`month-${page.month}`;
   const layout=revised.catalog.layouts.find(item=>item.surfaceId===page.id);
   assert.equal(layout.artworkUrl,`/assets/custom-${key}`);
   assert.equal(layout.layers.find(layer=>layer.type==='image').src,`/assets/custom-${key}`);
   assert.equal(layout.layers.at(-1).text,`Custom ${key}`);
   if(page.pageRole==='month')assert.equal(layout.layers.filter(layer=>layer.id.startsWith('calendar-date-')).length,calendarDates(2028,page.month).length);
  }
  const swapped=structuredClone(revised.catalog.typeSnapshot);swapped.revision++;
  [swapped.surfaces[1].month,swapped.surfaces[2].month]=[swapped.surfaces[2].month,swapped.surfaces[1].month];
  const reordered=await applyUpdate(revised,swapped);
  assert.equal(reordered.catalog.layouts.find(item=>item.surfaceId===swapped.surfaces[1].id).artworkUrl,'/assets/custom-month-2');
  assert.equal(reordered.catalog.layouts.find(item=>item.surfaceId===swapped.surfaces[2].id).artworkUrl,'/assets/custom-month-1');
  let transition=makeProduct('tshirt');
  for(const kind of ['calendar','backpack']) {
   const target=createProductType(kind,transition.catalog.typeId);target.revision=transition.catalog.typeRevision+1;
   transition=await applyUpdate(transition,target);
   assert.equal(transition.kind,kind);
   assert.equal(transition.catalog.typeSnapshot.kind,kind);
   assert.equal(transition.catalog.typeRevision,target.revision);
   assert.equal(transition.catalog.layouts.length,kind==='calendar'?13:2);
   const first=transition.catalog.typeSnapshot.surfaces.find(page=>page.id===transition.catalog.selectedSurfaceId);
   const layout=transition.catalog.layouts.find(item=>item.surfaceId===first.id);
   assert.equal(transition.artworkUrl,layout.artworkUrl);
   assert.deepEqual(transition.placement,layout.placement);
   assert.equal(transition.exportWidth,Math.round(first.widthMm*first.dpi/25.4));
   assert.equal(transition.exportHeight,Math.round(first.heightMm*first.dpi/25.4));
  }
 } finally {globalThis.fetch=nativeFetch;await server.close();}
});


test('layers-v6 retires old multi-panel approvals while preserving compatible v5 pixels',async t=>{
 assert.equal(MOCKUP_COMPOSITOR,'layers-v6');
 const backpack=makeProduct('backpack');
 backpack.catalog.selectedSurfaceId='main-panel';
 assert.equal(mockupCompositor(backpack,'layers-v5','front','main-panel'),'layers-v5');
 await checkApprovedVisual(t,backpack,backpack,'main-panel',true,'layers-v5');
 assert.equal(mockupCompositor(backpack,MOCKUP_COMPOSITOR,'front','main-panel'),MOCKUP_COMPOSITOR);
 await checkApprovedVisual(t,backpack,backpack,'main-panel',false,MOCKUP_COMPOSITOR);
 const blankPocket=structuredClone(backpack);
 const pocket=blankPocket.catalog.layouts.find(layout=>layout.surfaceId==='front-pocket');
 pocket.artworkUrl='';pocket.layers=[];
 assert.equal(mockupCompositor(blankPocket,'layers-v5','front','main-panel'),MOCKUP_COMPOSITOR);
 await checkApprovedVisual(t,blankPocket,blankPocket,'main-panel',false,'layers-v5');
 const single=makeProduct('tshirt');
 const front=single.catalog.typeSnapshot.surfaces.find(surface=>surface.views.includes('front'));
 const layout=single.catalog.layouts.find(item=>item.surfaceId===front.id);
 layout.layers=[{id:'tracked-text',type:'text',name:'Tracked title',visible:true,locked:false,x:.2,y:.2,width:.6,height:.2,rotation:0,text:'Tracked title',font:'Be Vietnam Pro',weight:700,sizePt:28,color:'#292d27',align:'center',tracking:12}];
 assert.equal(mockupCompositor(single,'layers-v5','front',front.id),MOCKUP_COMPOSITOR);
 await checkApprovedVisual(t,single,single,front.id,false,'layers-v5');
});


test('manual automatic-ink opt-out with the same stored color retires dark calendar approval',async t=>{
 const product=makeProduct('calendar');
 product.catalog.selectedColorId='navy';product.color='#24314b';
 const page=product.catalog.typeSnapshot.surfaces.find(surface=>surface.month===2);
 product.catalog.selectedSurfaceId=page.id;
 await checkApprovedVisual(t,product,product,page.id,false);
 const manual=structuredClone(product);
 const date=manual.catalog.layouts.find(layout=>layout.surfaceId===page.id).layers.find(layer=>layer.id==='calendar-date-1');
 assert.equal(date.autoContrast,true);assert.equal(date.color,'#292d27');
 date.autoContrast=false;
 await checkApprovedVisual(t,product,manual,page.id,true);
});
