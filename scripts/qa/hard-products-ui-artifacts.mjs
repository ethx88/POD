import {readFile, readdir, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import sharp from 'sharp';
import {validateCatalogProduct} from '../../shared/catalog.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function requireCondition(value,message) {if(!value)throw new Error(message);}
const table=Uint32Array.from({length:256},(_,value)=>{let crc=value;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);return crc>>>0;});
function crc32(bytes) {let crc=0xffffffff;for(const byte of bytes)crc=(crc>>>8)^table[(crc^byte)&255];return (crc^0xffffffff)>>>0;}

export function readZip(bytes) {
 let end=-1;
 for(let index=bytes.length-22;index>=Math.max(0,bytes.length-65557);index--) {
  if(bytes.readUInt32LE(index)===0x06054b50&&index+22+bytes.readUInt16LE(index+20)===bytes.length){end=index;break;}
 }
 requireCondition(end>=0,'ZIP end directory is missing.');
 requireCondition(bytes.readUInt16LE(end+4)===0&&bytes.readUInt16LE(end+6)===0,'Multi-disk ZIP is unsupported.');
 const count=bytes.readUInt16LE(end+10),centralOffset=bytes.readUInt32LE(end+16),centralSize=bytes.readUInt32LE(end+12);
 requireCondition(count===bytes.readUInt16LE(end+8)&&centralOffset+centralSize===end,'Invalid ZIP directory bounds.');
 const entries=new Map();let cursor=centralOffset;
 for(let index=0;index<count;index++) {
  requireCondition(cursor+46<=end&&bytes.readUInt32LE(cursor)===0x02014b50,'Invalid ZIP directory record.');
  const flags=bytes.readUInt16LE(cursor+8),method=bytes.readUInt16LE(cursor+10),crc=bytes.readUInt32LE(cursor+16),compressedSize=bytes.readUInt32LE(cursor+20),size=bytes.readUInt32LE(cursor+24);
  const nameLength=bytes.readUInt16LE(cursor+28),extraLength=bytes.readUInt16LE(cursor+30),commentLength=bytes.readUInt16LE(cursor+32),offset=bytes.readUInt32LE(cursor+42);
  const next=cursor+46+nameLength+extraLength+commentLength;
  requireCondition(next<=end&&(flags&1)===0&&[0,8].includes(method),'Unsupported or truncated ZIP record.');
  const name=bytes.subarray(cursor+46,cursor+46+nameLength).toString('utf8');
  requireCondition(name&&!entries.has(name)&&!name.startsWith('/')&&!name.split('/').includes('..'),'Invalid ZIP entry name.');
  requireCondition(offset+30<=centralOffset&&bytes.readUInt32LE(offset)===0x04034b50,'Invalid ZIP local record.');
  const localNameLength=bytes.readUInt16LE(offset+26),localExtraLength=bytes.readUInt16LE(offset+28);
  requireCondition(bytes.readUInt16LE(offset+8)===method&&bytes.readUInt16LE(offset+6)===flags,'ZIP local method or flags differ.');
  requireCondition(bytes.subarray(offset+30,offset+30+localNameLength).toString('utf8')===name,'ZIP local name differs.');
  if(!(flags&8))requireCondition(bytes.readUInt32LE(offset+14)===crc&&bytes.readUInt32LE(offset+18)===compressedSize&&bytes.readUInt32LE(offset+22)===size,'ZIP local sizes or CRC differ.');
  const start=offset+30+localNameLength+localExtraLength;
  requireCondition(start+compressedSize<=centralOffset,'ZIP payload exceeds file bounds.');
  const payload=bytes.subarray(start,start+compressedSize);
  const data=method===0?payload:inflateRawSync(payload,{maxOutputLength:Math.max(1,size)});
  requireCondition(data.length===size&&crc32(data)===crc,`ZIP CRC or size mismatch: ${name}`);
  entries.set(name,{data,method,crc32:crc.toString(16).padStart(8,'0'),size,sha256:hash(data)});cursor=next;
 }
 requireCondition(cursor===centralOffset+centralSize,'ZIP directory length differs.');
 return entries;
}

async function verifyPng(bytes,width,height,name) {
 requireCondition(bytes.length>24&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),`PNG signature mismatch: ${name}`);
 const metadata=await sharp(bytes).metadata();
 requireCondition(metadata.format==='png'&&metadata.width===width&&metadata.height===height,`PNG dimensions differ: ${name} (${metadata.width}x${metadata.height}, expected ${width}x${height})`);
 // Decode every scanline to catch truncated image payloads without treating decoding as visual acceptance.
 await sharp(bytes).stats();
 return {file:name,width,height,bytes:bytes.length,sha256:hash(bytes),decoded:true};
}

export async function verifyArtifacts({exportsDirectory,statePath}) {
 const stateBytes=await readFile(statePath),state=JSON.parse(stateBytes);
 const kinds=['backpack','socks','calendar','bucket-hat','pet-bowl'];
 const additionalCalendarId='e3be99d8-19e5-4029-b800-70e039b18801';
 const additionalCalendar=state.products.find(product=>product.id===additionalCalendarId);
 requireCondition(state.products.length===(additionalCalendar?6:5),'Expected the original five products and at most the known additional calendar.');
 const products=kinds.map(kind=>{
  const matches=state.products.filter(product=>product.kind===kind&&product.id!==additionalCalendarId);
  requireCondition(matches.length===1,`Expected one saved product for ${kind}.`);
  validateCatalogProduct(matches[0]);return matches[0];
 });
 if(additionalCalendar){requireCondition(additionalCalendar.kind==='calendar','The additional product must be a calendar.');validateCatalogProduct(additionalCalendar);products.push(additionalCalendar);}
 const byKind=Object.fromEntries(products.filter(product=>product.id!==additionalCalendarId).map(product=>[product.kind,product]));
 const textLayers=(product,surfaceId)=>product.catalog.layouts.filter(layout=>!surfaceId||layout.surfaceId===surfaceId).flatMap(layout=>layout.layers??[]).filter(layer=>layer.type==='text');
 const hasText=(product,text,surfaceId)=>textLayers(product,surfaceId).some(layer=>layer.text===text);
 const bag=byKind.backpack;
 requireCondition(hasText(bag,'MAIN 123','main-panel')&&hasText(bag,'POCKET 456','front-pocket')&&!hasText(bag,'POCKET 456','main-panel')&&!hasText(bag,'MAIN 123','front-pocket'),'Backpack labels were not saved independently.');
 const socks=byKind.socks,hat=byKind['bucket-hat'],bowl=byKind['pet-bowl'],calendar=byKind.calendar;
 requireCondition(socks.catalog.selectedSizeId==='l'&&hasText(socks,'SOCKS 321'),'Socks size or saved label differs.');
 requireCondition(hat.catalog.selectedSizeId==='l-xl'&&hat.color==='#1d1d1f'&&hasText(hat,'BUCKET 789'),'Bucket hat variant or label differs.');
 requireCondition(textLayers(hat).find(layer=>layer.text==='BUCKET 789')?.color.toLowerCase()==='#ffffff','Bucket hat custom text must be white.');
 requireCondition(hasText(bowl,'PET BOWL 654'),'Pet bowl saved label differs.');
 const pages=calendar.catalog.typeSnapshot.surfaces;
 const february=pages.find(page=>page.pageRole==='month'&&page.month===2);
 requireCondition(calendar.catalog.typeSnapshot.calendarYear===2028&&calendar.catalog.selectedSurfaceId===february?.id,'Calendar year or selected February page differs.');
 const dates=textLayers(calendar,february.id).filter(layer=>/^calendar-date-\d+$/.test(layer.id));
 requireCondition(dates.length===29&&dates.some(layer=>layer.text==='29'),'February 2028 must contain 29 real date text layers.');
 requireCondition(hasText(calendar,'FEBRUARY 2028',february.id),'Calendar custom February text was not saved.');
 const files=(await readdir(exportsDirectory)).sort();
 const expectedExports=[['backpack','main-panel',2362,2598],['backpack','front-pocket',2362,1299],['socks','front',1063,2362],['bucket-hat','front',1417,768],['pet-bowl','wrap',4724,827]];
 const pngs=[];const used=new Set();
 for(const [kind,surfaceId,width,height] of expectedExports) {
  const candidates=files.filter(file=>file.endsWith(`-${surfaceId}.png`)&&!used.has(file));
  const matched=[];
  for(const file of candidates){const bytes=await readFile(resolve(exportsDirectory,file));const metadata=await sharp(bytes).metadata();if(metadata.width===width&&metadata.height===height)matched.push({file,bytes});}
  requireCondition(matched.length===1,`Expected one ${kind}/${surfaceId} PNG at ${width}x${height}.`);
  used.add(matched[0].file);pngs.push({kind,surfaceId,...await verifyPng(matched[0].bytes,width,height,matched[0].file)});
 }
 const calendars=products.filter(product=>product.kind==='calendar');
 const calendarRecipes=[];
 for(const mockup of state.mockups??[]) {
  const recipe=mockup.templateRecipe;
  if(recipe?.product?.kind!=='calendar'&&recipe?.product?.catalog?.typeSnapshot?.kind!=='calendar')continue;
  const saved=calendars.find(product=>product.id===mockup.productId);
  requireCondition(saved&&recipe.product.id===saved.id,`Calendar recipe references an unknown product: ${mockup.id}`);
  requireCondition(recipe.version===2&&recipe.view==='front'&&recipe.templateRevision==='native-alpha-v4'&&recipe.compositor==='layers-v6',`Calendar recipe revision or view differs: ${mockup.id}`);
  validateCatalogProduct(recipe.product);
  const page=recipe.product.catalog.typeSnapshot.surfaces.find(page=>page.id===recipe.surfaceId);
  const knownPage=saved.catalog.typeSnapshot.surfaces.find(page=>page.id===recipe.surfaceId);
  requireCondition(page&&knownPage&&page.pageRole===knownPage.pageRole&&page.month===knownPage.month,`Calendar recipe has an unknown page ID or semantic mismatch: ${mockup.id}`);
  requireCondition(recipe.product.catalog.typeSnapshot.calendarYear===2028,`Calendar recipe year differs: ${mockup.id}`);
  if(saved.id===additionalCalendarId) {
   const label=page.pageRole==='cover'?'CALENDAR COVER':`PAGE ${String(page.month).padStart(2,'0')}`;
   requireCondition(hasText(recipe.product,label,page.id),`Calendar recipe lost its custom page text: ${mockup.id}`);
   requireCondition(textLayers(recipe.product,page.id).filter(layer=>layer.id.startsWith('calendar-')).every(layer=>layer.autoContrast===true),`Calendar recipe lost generated automatic contrast: ${mockup.id}`);
  }
  calendarRecipes.push({mockupId:mockup.id,productId:saved.id,imageUrl:mockup.imageUrl,surfaceId:page.id,pageRole:page.pageRole,month:page.month,color:recipe.product.color,compositor:recipe.compositor,snapshotSha256:hash(Buffer.from(JSON.stringify(recipe.product)))});
 }
 let additionalRecipeCoverage;
 if(additionalCalendar) {
  requireCondition(additionalCalendar.color==='#1d1d1f','New saved calendar must retain black paper.');
  const recipes=calendarRecipes.filter(recipe=>recipe.productId===additionalCalendarId);
  const white=recipes.filter(recipe=>recipe.color==='#ffffff');
  const whitePages=new Set(white.map(recipe=>recipe.surfaceId));
  requireCondition(whitePages.size===13&&additionalCalendar.catalog.typeSnapshot.surfaces.every(page=>whitePages.has(page.id)),'New calendar requires saved white-paper recipes for all thirteen pages.');
  const darkFebruary=recipes.filter(recipe=>recipe.color==='#1d1d1f'&&recipe.pageRole==='month'&&recipe.month===2);
  requireCondition(darkFebruary.length>=1,'New calendar requires a saved black-paper February recipe.');
  additionalRecipeCoverage={productId:additionalCalendarId,whitePageCount:whitePages.size,whitePages:[...whitePages].sort(),blackFebruaryRecipeIds:darkFebruary.map(recipe=>recipe.mockupId)};
 }
 const zipNames=files.filter(file=>file.endsWith('.zip'));
 requireCondition(zipNames.length===calendars.length,'Expected one ZIP per saved calendar.');
 const safeFileName=value=>value.trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'artwork';
 const calendarZips=[];const matchedProductIds=new Set();
 for(const zipName of zipNames) {
  const zipBytes=await readFile(resolve(exportsDirectory,zipName)),entries=readZip(zipBytes);
  requireCondition(entries.size===14&&entries.has('manifest.json'),'Calendar ZIP requires 13 PNGs and manifest.');
  const manifest=JSON.parse(entries.get('manifest.json').data.toString('utf8'));
  requireCondition(manifest.version===1&&manifest.year===2028&&manifest.pages.length===13,'Calendar manifest year or page count differs.');
  const matches=calendars.filter(product=>manifest.productId?product.id===manifest.productId:zipName===`${safeFileName(product.title)}-${manifest.year}.zip`);
  requireCondition(matches.length===1&&!matchedProductIds.has(matches[0].id),`ZIP must match one known saved calendar: ${zipName}`);
  const matchedCalendar=matches[0];matchedProductIds.add(matchedCalendar.id);
  requireCondition(matchedCalendar.catalog.typeSnapshot.calendarYear===manifest.year,'ZIP year differs from saved calendar.');
  const calendarPages=matchedCalendar.catalog.typeSnapshot.surfaces;
  const feb=calendarPages.find(page=>page.pageRole==='month'&&page.month===2);
  const febDates=textLayers(matchedCalendar,feb.id).filter(layer=>/^calendar-date-\d+$/.test(layer.id));
  requireCondition(febDates.length===29&&febDates.some(layer=>layer.text==='29'),'Every saved 2028 calendar must contain 29 February date text layers.');
  const additional=matchedCalendar.id===additionalCalendarId;
  if(additional) {
   const selected=calendarPages.find(page=>page.id===matchedCalendar.catalog.selectedSurfaceId);
   requireCondition(selected?.pageRole==='month'&&selected.month===2,'New calendar must retain selected February page.');
   for(const page of calendarPages) {
    const expected=page.pageRole==='cover'?'CALENDAR COVER':`PAGE ${String(page.month).padStart(2,'0')}`;
    requireCondition(hasText(matchedCalendar,expected,page.id),`New calendar custom text missing on ${page.id}: ${expected}`);
    const systemText=textLayers(matchedCalendar,page.id).filter(layer=>layer.id.startsWith('calendar-'));
    requireCondition(systemText.length>0&&systemText.every(layer=>layer.autoContrast===true),`New calendar generated text requires autoContrast on ${page.id}`);
   }
  }
  const calendarPngs=[];
  for(const [order,page] of manifest.pages.entries()) {
   const month=order||undefined,name=order===0?'00-cover.png':`${String(order).padStart(2,'0')}-month-${String(order).padStart(2,'0')}.png`;
   const surface=calendarPages.find(surface=>surface.pageRole===(order===0?'cover':'month')&&(order===0||surface.month===month));
   requireCondition(page.order===order&&page.pageRole===(order===0?'cover':'month')&&page.month===month&&page.file===name&&page.surfaceId===surface?.id,`Calendar manifest page order or metadata differs at ${order}.`);
   requireCondition(page.width===2480&&page.height===3508&&page.widthMm===210&&page.heightMm===297&&page.dpi===300,`Calendar manifest dimensions differ at ${order}.`);
   const entry=entries.get(name);requireCondition(entry,`Missing calendar PNG: ${name}`);
   calendarPngs.push({order,pageRole:page.pageRole,month,crc32:entry.crc32,method:entry.method,...await verifyPng(entry.data,2480,3508,name)});
  }
  requireCondition(new Set(calendarPngs.map(page=>page.sha256)).size===13,'Calendar page PNGs must have distinct hashes.');
  calendarZips.push({file:zipName,productId:matchedCalendar.id,matchedBy:manifest.productId?'manifest.productId':'saved-title filename',bytes:zipBytes.length,sha256:hash(zipBytes),entryCount:entries.size,year:manifest.year,pages:calendarPngs,allCrcValid:true,distinctPageHashes:true,februaryDateLayers:febDates.length,...(additional?{allCustomPageTextsSaved:true,generatedAutoContrast:true,selectedMonth:2}:{})});
 }

 return {status:'pass',state:{file:statePath,sha256:hash(stateBytes),products:products.map(product=>({id:product.id,kind:product.kind,revision:product.revision,selectedSurfaceId:product.catalog.selectedSurfaceId,selectedColorId:product.catalog.selectedColorId,selectedSizeId:product.catalog.selectedSizeId})),calendarYear:2028,februaryDateLayers:dates.length,customTextPersistence:true,separateBackpackLabels:true},pngs,calendarZip:calendarZips.find(zip=>zip.productId===calendar.id),calendarZips,calendarRecipes,additionalRecipeCoverage,limits:['Structural artifact verification and saved-state inspection only; no native UI, visual, restart, physical print or live Shopify acceptance.']};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const {values}=parseArgs({options:{exports:{type:'string',default:resolve(root,'artifacts/hard-products/app-exports')},state:{type:'string',default:resolve(root,'artifacts/hard-products/app-state-before-restart.json')},output:{type:'string',default:resolve(root,'artifacts/hard-products/ui-artifact-verification.json')}}});
 let report;
 try {report={schemaVersion:1,...await verifyArtifacts({exportsDirectory:resolve(values.exports),statePath:resolve(values.state)})};}
 catch(error){report={schemaVersion:1,status:'fail',error:error.message};process.exitCode=1;}
 await mkdir(dirname(resolve(values.output)),{recursive:true});await writeFile(resolve(values.output),`${JSON.stringify(report,null,2)}\n`);
 console.log(JSON.stringify({status:report.status,output:resolve(values.output),pngCount:report.pngs?.length,calendarZipCount:report.calendarZips?.length,calendarPageCount:report.calendarZips?.reduce((total,zip)=>total+zip.pages.length,0),error:report.error}));
}
