import {fitLayerToSurfaces} from './print-layout.mjs';
// UTC arithmetic keeps printed weekdays independent of the desktop timezone.
export function normalizeCalendarYear(year) {
 const value = Math.trunc(Number(year));
 return Number.isFinite(value) && value >= 1900 && value <= 9999 ? value : new Date().getUTCFullYear();
}
export function createCalendarSurfaces() {
 return Array.from({length:13},(_,index)=>({id:index ? `month-${String(index).padStart(2,'0')}`:'cover',name:index ? `Tháng ${index}`:'Bìa',kind:'flat',widthMm:210,heightMm:297,dpi:300,safeInsetMm:3,handleGapMm:0,views:['front'],pageRole:index ? 'month':'cover',...(index ? {month:index}:{})}));
}
export function calendarPageOrder(surfaces) {
 return [...surfaces].sort((a,b)=>(a.pageRole==='cover'?0:a.month??99)-(b.pageRole==='cover'?0:b.month??99));
}
export function calendarDates(year,month) {
 year=normalizeCalendarYear(year);
 const start=(new Date(Date.UTC(year,month-1,1)).getUTCDay()+6)%7;
 const count=new Date(Date.UTC(year,month,0)).getUTCDate();
 return Array.from({length:count},(_,index)=>({day:index+1,column:(start+index)%7,row:Math.floor((start+index)/7)}));
}
export function createCalendarLayers(surface,year,artworkUrl='',designId) {
 year=normalizeCalendarYear(year);
 const monthly=surface.pageRole==='month';
 const base={visible:true,locked:true,rotation:0};
 const text=(id,name,value,x,y,width,height,sizePt,weight=400)=>({...base,id:`calendar-${id}`,type:'text',autoContrast:true,name,text:value,font:'Be Vietnam Pro',weight,sizePt,color:'#292d27',align:'center',tracking:0,x,y,width,height});
 const layers=artworkUrl ? [{...base,id:'calendar-photo',type:'image',name:'Ảnh lịch',locked:false,src:artworkUrl,designId,x:.04,y:.04,width:.92,height:monthly?.51:.76}]:[];
 if (!monthly) return [...layers,text('cover-title','Năm lịch',String(year),.08,.83,.84,.09,48,700)];
 const month=surface.month;
 if (!Number.isInteger(month)||month<1||month>12) throw new Error('Trang lịch thiếu tháng hợp lệ.');
 layers.push(text('month-title','Tiêu đề tháng',`THÁNG ${month} · ${year}`,.04,.57,.92,.05,24,700));
 const weekdays=['T2','T3','T4','T5','T6','T7','CN'];
 weekdays.forEach((value,index)=>layers.push(text(`weekday-${index}`,'Thứ',value,.06+index*.126,.635,.118,.035,12,600)));
 calendarDates(year,month).forEach(({day,column,row})=>layers.push(text(`date-${day}`,`Ngày ${day}`,String(day),.06+column*.126,.683+row*.044,.118,.039,15)));
 return layers;
}
export function updateCalendarYear(catalog,year,artworkUrl='',designId) {
 year=normalizeCalendarYear(year);
 const layouts=catalog.typeSnapshot.surfaces.map(surface=>{
  const existing=catalog.layouts.find(layout=>layout.surfaceId===surface.id);
  const sizeIds=[...new Set((catalog.variants??[]).filter(variant=>variant.enabled).map(variant=>variant.sizeId))];
  if(!sizeIds.length) sizeIds.push(catalog.selectedSizeId);
  const resolvedSurfaces=sizeIds.map(sizeId=>({...surface,...catalog.typeSnapshot.sizes?.find(size=>size.id===sizeId)?.surfaceOverrides?.[surface.id]}));
  const generated=createCalendarLayers(surface,year,existing?.artworkUrl??artworkUrl,existing?.designId??designId).map(layer=> {
   const seeded=layer.type==='image'&&layer.id==='calendar-photo'&&existing&&!Array.isArray(existing.layers)
    ? {...layer,...Object.fromEntries(['x','y','width','height','rotation'].map(key=>[key,existing.placement[key]]))}:layer;
   return fitLayerToSurfaces(seeded,resolvedSurfaces);
  });
  if (!existing) {
   const placementSizeIds=[...new Set((catalog.variants??[]).map(variant=>variant.sizeId))];
   if(!placementSizeIds.length) placementSizeIds.push(catalog.selectedSizeId);
   const placementSurfaces=placementSizeIds.map(sizeId=>({...surface,...catalog.typeSnapshot.sizes?.find(size=>size.id===sizeId)?.surfaceOverrides?.[surface.id]}));
   return {surfaceId:surface.id,artworkUrl,designId,placement:fitLayerToSurfaces({x:0,y:0,width:1,height:1,rotation:0},placementSurfaces),layers:generated};
  }
  const oldLayers=existing.layers??generated;
  // Only generated date and title layers change; photos and user layers retain their exact edits.
  const system=id=>/^calendar-(?:date-(?:[1-9]|[12]\d|3[01])|weekday-[0-6]|month-title|cover-title)$/.test(id);
  const replacements=new Map(generated.filter(layer=>system(layer.id)).map(layer=>[layer.id,layer]));
  const layers=[];
  let insertionIndex=-1;
  for(const layer of oldLayers) {
   if(!system(layer.id)) {layers.push(layer);continue;}
   const replacement=replacements.get(layer.id);
   if(replacement) {
    const style=Object.fromEntries(['font','weight','sizePt','color','align','tracking','visible','locked','autoContrast'].map(key=>[key,layer[key]]));
    const keepGeometry=!layer.id.startsWith('calendar-date-')||year===catalog.typeSnapshot.calendarYear;
    const geometry=keepGeometry?Object.fromEntries(['x','y','width','height','rotation'].map(key=>[key,layer[key]])):{};
    layers.push({...replacement,...style,...geometry});replacements.delete(layer.id);
   }
   insertionIndex=layers.length;
  }
  // A newly introduced leap day must not undo an explicit choice to hide the previous February's dates.
  const previousYear=catalog.typeSnapshot.calendarYear;
  const newLeapDay=replacements.get('calendar-date-29');
  if(newLeapDay&&surface.pageRole==='month'&&surface.month===2&&Number.isInteger(previousYear)&&previousYear>=1900&&previousYear<=9999&&previousYear!==year&&Array.isArray(existing.layers)) {
   const previousFebruary=calendarDates(previousYear,2);
   if(previousFebruary.length===28) {
    const previousIds=new Set(previousFebruary.map(({day})=>`calendar-date-${day}`));
    const priorDates=existing.layers.filter(layer=>previousIds.has(layer.id));
    if(priorDates.length&&priorDates.every(layer=>layer.type==='text'&&layer.visible===false)) replacements.set(newLeapDay.id,{...newLeapDay,visible:false});
   }
  }
  // New leap-day layers belong with the dates, below user overlays above the calendar stack.
  if(insertionIndex<0) insertionIndex=layers.findIndex(layer=>layer.id==='calendar-photo')+1;
  layers.splice(insertionIndex,0,...replacements.values());
  return {...existing,layers};
 });
 return {...catalog,typeSnapshot:{...catalog.typeSnapshot,calendarYear:year},layouts:[...catalog.layouts.filter(layout=>!catalog.typeSnapshot.surfaces.some(surface=>surface.id===layout.surfaceId)),...layouts]};
}
