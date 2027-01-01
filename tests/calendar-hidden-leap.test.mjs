import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createProductType,createCatalogProduct,validateCatalogProduct} from '../shared/catalog.mjs';
import {calendarDates,createCalendarLayers,updateCalendarYear} from '../shared/calendar.mjs';
import {layerDrawsInk,layersForColor,layoutDrawsInk} from '../shared/print-layout.mjs';

const febId='month-02',id29='calendar-date-29',id1='calendar-date-1';
const isDate=l=>/^calendar-date-(?:[1-9]|[12]\d|3[01])$/.test(l.id);
const date='2026-12-30T00:00:00.000Z',photoSrc='/assets/11111111-1111-4111-8111-111111111111';
const page=(c,id=febId)=>c.layouts.find(l=>l.surfaceId===id);
const surface=(c,id=febId)=>c.typeSnapshot.surfaces.find(s=>s.id===id);
const dates=c=>(page(c).layers??[]).filter(isDate);
const dateBy=(c,id)=>dates(c).find(l=>l.id===id);
const effective=(p,c)=>layersForColor(page(c),c.selectedColorId,p.color);
const ink=(p,c)=>effective(p,c).filter(layerDrawsInk).map(l=>l.id);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const dateIds=n=>Array.from({length:n},(_,i)=>'calendar-date-'+(i+1));
const nonFeb=c=>c.layouts.filter(l=>l.surfaceId!==febId);
const geometry=l=>['x','y','width','height','rotation'].map(k=>l[k]);
const styleKeys=['font','weight','sizePt','color','align','tracking','visible','locked','autoContrast'];

function fixture(tag,year=2027,art='') {
 const type=createProductType('calendar','qa-type-'+tag,'Lịch QA');
 type.calendarYear=year;type.createdAt=date;type.updatedAt=date;
 const design={id:'qa-design-'+tag,title:'QA design',imageUrl:art,createdAt:date,tags:[]};
 const p=createCatalogProduct(type,design,{id:'qa-product-'+tag,colorIds:['white'],sizeIds:[type.sizes[0].id]});
 p.createdAt=date;p.title='Lịch QA';p.catalog.selectedSurfaceId=febId;
 validateCatalogProduct(p);return p;
}
function hideDates(p){for(const l of dates(p.catalog))l.visible=false;}
function hidePage(p){for(const l of page(p.catalog).layers)l.visible=false;}
function customize(p){
 const l=dateBy(p.catalog,id1);
 Object.assign(l,{font:'Lora',weight:700,sizePt:18,color:'#bb1133',align:'right',tracking:3,locked:false,autoContrast:false,x:l.x+.001});
}
function addOverlays(p){
 const l=page(p.catalog),example=l.layers.find(isDate);
 const middle={...example,id:'user-middle',name:'Giữ giữa',text:'Giữ giữa',visible:false,locked:false,x:.15,y:.1,width:.3,height:.06,rotation:0};
 const above={...middle,id:'user-above',name:'Giữ trên',text:'Giữ trên',x:.35,y:.2};
 l.layers.splice(l.layers.findIndex(isDate)+4,0,middle);l.layers.push(above);
 return {middle,above};
}
function transition(p,year){
 validateCatalogProduct(p);
 const before=structuredClone(p),serialized=JSON.stringify(p);
 const c=updateCalendarYear(p.catalog,year,p.artworkUrl,p.designId);
 assert.deepEqual(p,before,'input model immutable');assert.equal(JSON.stringify(p),serialized,'serialized input exact');
 assert.equal(c.typeSnapshot.calendarYear,year);
 assert.deepEqual({...c.typeSnapshot,calendarYear:p.catalog.typeSnapshot.calendarYear},p.catalog.typeSnapshot);
 assert.deepEqual({...c,typeSnapshot:p.catalog.typeSnapshot,layouts:p.catalog.layouts},p.catalog,'variant, selected surface, type metadata unchanged');
 assert.equal(c.selectedSurfaceId,febId);assert.deepEqual(c.layouts.map(x=>x.surfaceId),p.catalog.layouts.map(x=>x.surfaceId));
 validateCatalogProduct({...p,catalog:c});return c;
}
function assertCount(c,n){assert.deepEqual(dates(c).map(l=>l.id),dateIds(n));}
function assertLeapGeometry(c){
 const n=dateBy(c,id29);assert.ok(n);assert.deepEqual(calendarDates(2028,2).at(-1),{day:29,column:1,row:4});
 assert.equal(n.text,'29');assert.equal(n.locked,true);assert.equal(n.type,'text');
 // Independent fixed 2028-02-29 Tuesday coordinate (Monday-start, zero-based row4).
 assert.deepEqual(geometry(n),[.06+.126,.683+4*.044,.118,.039,0]);
 const expected=createCalendarLayers(surface(c),2028,page(c).artworkUrl,page(c).designId).find(l=>l.id===id29);
 assert.deepEqual({...n,visible:true},expected,'only new leap label visibility is allowed to differ');
}
function commonDates(p,c){
 const expected=createCalendarLayers(surface(c),c.typeSnapshot.calendarYear,page(c).artworkUrl,page(c).designId);
 for(const l of dates(p.catalog)){
  const have=dateBy(c,l.id);if(!have)continue;
  for(const k of styleKeys)assert.equal(have[k],l[k],l.id+' '+k);
  const e=expected.find(x=>x.id===l.id);assert.ok(e);
  assert.deepEqual(geometry(have),c.typeSnapshot.calendarYear===p.catalog.typeSnapshot.calendarYear?geometry(l):geometry(e),l.id+' geometry');
  assert.equal(have.text,e.text);assert.equal(have.type,'text');
 }
}
function compareOtherPages(p,c){
 const control=structuredClone(p);page(control.catalog).layers=createCalendarLayers(surface(control.catalog),control.catalog.typeSnapshot.calendarYear,page(control.catalog).artworkUrl,page(control.catalog).designId);
 const ordinary=transition(control,c.typeSnapshot.calendarYear);
 assert.deepEqual(nonFeb(c),nonFeb(ordinary),'only February fixture changes may affect that page');
}
function proof(name,p,c,target=false){
 const n=dateBy(c,id29),actual=ink(p,c),normalized=structuredClone(c);
 if(target){const fresh=dateBy(normalized,id29);assert.ok(fresh);fresh.visible=true;}
 console.log('LEAP_PROOF '+JSON.stringify({name,year:c.typeSnapshot.calendarYear,sourceYear:p.catalog.typeSnapshot.calendarYear,selected:c.selectedSurfaceId,source:hash(p),result:hash(c),normalizedResult:hash(normalized),otherPages:hash(nonFeb(c)),dates:dates(c).map(l=>({id:l.id,visible:l.visible??null})),ink:actual,drawsInk:layoutDrawsInk(page(c),surface(c),c.selectedColorId),day29:n??null,order:page(c).layers.map(l=>l.id)}));
 return actual;
}

test('blank February stays blank when a newly generated leap day is added',()=>{
 const p=fixture('blank');customize(p);const {middle,above}=addOverlays(p);hidePage(p);
 const old=page(p.catalog).layers;assertCount(p.catalog,28);assert.deepEqual(ink(p,p.catalog),[]);assert.equal(layoutDrawsInk(page(p.catalog),surface(p.catalog),p.catalog.selectedColorId),false);
 const same=transition(p,2027);assert.deepEqual(same,p.catalog);assert.deepEqual(ink(p,same),[]);
 const next=transition(p,2028);assertCount(next,29);commonDates(p,next);assertLeapGeometry(next);compareOtherPages(p,next);
 const after=page(next).layers;assert.deepEqual(after.filter(l=>l.id!==id29).map(l=>l.id),old.map(l=>l.id));assert.equal(after.at(-2).id,id29);assert.strictEqual(after.find(l=>l.id===middle.id),middle);assert.strictEqual(after.at(-1),above);
 const actual=proof('blank',p,next,true);
 assert.equal(dateBy(next,id29).visible,false,'new leap day must inherit explicit whole-date-set hide intent');
 assert.deepEqual(actual,[],'blank stays structurally blank');assert.equal(layoutDrawsInk(page(next),surface(next),next.selectedColorId),false);
});

test('whole hidden date set does not hide independently visible photo or heading',()=>{
 const p=fixture('photo-heading',2027,photoSrc);const l=page(p.catalog);
 const photo=l.layers.find(x=>x.id==='calendar-photo'),heading=l.layers.find(x=>x.id==='calendar-month-title');
 photo.x+=.002;photo.locked=true;heading.color='#123456';heading.autoContrast=false;
 for(const x of l.layers)if(x.id.startsWith('calendar-weekday-'))x.visible=false;
 hideDates(p);const {middle,above}=addOverlays(p);assert.deepEqual(ink(p,p.catalog),['calendar-photo','calendar-month-title']);
 const next=transition(p,2028);assertCount(next,29);commonDates(p,next);assertLeapGeometry(next);compareOtherPages(p,next);
 assert.strictEqual(page(next).layers.find(x=>x.id===photo.id),photo);
 assert.deepEqual(page(next).layers.find(x=>x.id===heading.id),{...heading,text:'THÁNG 2 · 2028'});
 assert.strictEqual(page(next).layers.find(x=>x.id===middle.id),middle);assert.strictEqual(page(next).layers.at(-1),above);
 assert.deepEqual(page(next).layers.filter(x=>x.id!==id29).map(x=>x.id),l.layers.map(x=>x.id));assert.equal(page(next).layers.at(-2).id,id29);
 const actual=proof('photo-heading',p,next,true);
 assert.equal(dateBy(next,id29).visible,false,'new leap day respects hidden dates even with separate visible content');
 assert.deepEqual(actual,['calendar-photo','calendar-month-title']);assert.equal(layoutDrawsInk(page(next),surface(next),next.selectedColorId),true);
});

test('a missing ordinary date during leap transition keeps normal regeneration separate',()=>{
 const p=fixture('missing-ordinary-leap');hidePage(p);page(p.catalog).layers=page(p.catalog).layers.filter(x=>x.id!==id1);
 const next=transition(p,2028);
 // Existing regeneration appends missing IDs with the new leap day; preserve this existing order.
 assert.deepEqual(dates(next).map(x=>x.id),[...dateIds(28).slice(1),id1,id29]);commonDates(p,next);assertLeapGeometry(next);
 assert.equal(dateBy(next,id1).visible,true,'missing ordinary date is not new to historical calendar');
 const actual=proof('missing-ordinary-leap',p,next,true);
 assert.equal(dateBy(next,id29).visible,false,'only the genuinely newly introduced leap day inherits hidden-set intent');
 assert.deepEqual(actual,[id1]);
});

test('default visible dates still gain a visible leap day',()=>{
 const p=fixture('default');const next=transition(p,2028);assertCount(next,29);commonDates(p,next);assertLeapGeometry(next);
 assert.equal(dateBy(next,id29).visible,true);assert.equal(ink(p,next).filter(x=>x.startsWith('calendar-date-')).length,29);proof('default',p,next);
});

test('mixed hidden and visible dates keep the old flags and show a new leap day',()=>{
 const p=fixture('mixed');dateBy(p.catalog,'calendar-date-28').visible=false;customize(p);
 const next=transition(p,2028);assertCount(next,29);commonDates(p,next);assertLeapGeometry(next);
 assert.equal(dateBy(next,'calendar-date-28').visible,false);assert.equal(dateBy(next,id1).visible,true);assert.equal(dateBy(next,id29).visible,true);proof('mixed',p,next);
});

test('missing legacy visibility does not count as explicitly hidden',()=>{
 const p=fixture('legacy-visible');hideDates(p);delete dateBy(p.catalog,id1).visible;assert.equal(layerDrawsInk(dateBy(p.catalog,id1)),true);
 const next=transition(p,2028);assertCount(next,29);commonDates(p,next);assertLeapGeometry(next);
 assert.equal(dateBy(next,id1).visible,undefined);assert.equal(dateBy(next,id29).visible,true);proof('legacy-visible',p,next);
});

test('no prior generated dates never implies an intent to hide new dates',()=>{
 for(const mode of ['only-user','explicit-empty','legacy-no-layers']){
  const p=fixture(mode);const l=page(p.catalog);
  if(mode==='only-user'){
   const user={...l.layers.find(isDate),id:'user-date',text:'user',visible:false,locked:false};l.layers=[user];
  }else if(mode==='explicit-empty')l.layers=[];else delete l.layers;
  const next=transition(p,2028);assertCount(next,29);assertLeapGeometry(next);
  assert.ok(dates(next).every(x=>x.visible===true));if(mode==='only-user')assert.strictEqual(page(next).layers.at(-1),l.layers[0]);proof(mode,p,next);
 }
});

test('same-year complete hidden model is exact and leap to non-leap removes only excess date',()=>{
 const p=fixture('same-and-shrink',2028);hidePage(p);customize(p);const same=transition(p,2028);assert.deepEqual(same,p.catalog);assert.deepEqual(ink(p,same),[]);
 const next=transition(p,2027);assertCount(next,28);commonDates(p,next);assert.equal(dateBy(next,id29),undefined);assert.deepEqual(ink(p,next),[]);assert.equal(layoutDrawsInk(page(next),surface(next),next.selectedColorId),false);
 proof('same-hidden',p,same);proof('shrink-hidden',p,next);
});

test('ordinary missing date regeneration is unchanged for same-year and non-leap target',()=>{
 for(const year of [2027,2029]){
  const p=fixture('ordinary-missing-'+year);hidePage(p);page(p.catalog).layers=page(p.catalog).layers.filter(x=>x.id!==id1);
  const next=transition(p,year);assert.deepEqual(dates(next).map(x=>x.id),[...dateIds(28).slice(1),id1]);commonDates(p,next);
  assert.equal(dateBy(next,id1).visible,true);assert.equal(dateBy(next,id29),undefined);assert.deepEqual(ink(p,next),[id1]);proof('ordinary-missing-'+year,p,next);
 }
});

test('missing February 29 already in the historical calendar keeps existing regeneration defaults',()=>{
 for(const year of [2028,2032]){
  const p=fixture('missing-historical-leap-'+year,2028);hidePage(p);page(p.catalog).layers=page(p.catalog).layers.filter(x=>x.id!==id29);
  const next=transition(p,year);assertCount(next,29);commonDates(p,next);assert.equal(dateBy(next,id29).visible,true);assert.deepEqual(ink(p,next),[id29]);proof('missing-historical-leap-'+year,p,next);
 }
});

test('century leap and non-leap controls retain correct date counts',()=>{
 const a=fixture('century-leap',1999),leap=transition(a,2000);assertCount(leap,29);assert.equal(dateBy(leap,id29).visible,true);commonDates(a,leap);proof('century-leap',a,leap);
 const b=fixture('century-nonleap',2099);hidePage(b);const non=transition(b,2100);assertCount(non,28);assert.equal(dateBy(non,id29),undefined);commonDates(b,non);assert.deepEqual(ink(b,non),[]);proof('century-nonleap',b,non);
});
