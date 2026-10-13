window.__catalogMigrationQA={status:'running'};
(async()=>{
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 const {migrateCatalog}=await import('/shared/catalog.mjs');
 const state=await fetch('/api/state').then(r=>r.json());
 const artwork=state.designs[0].imageUrl;
 const records=new Map();
 const oldProducts=['tshirt','sweatshirt','hoodie','mug','tote','poster'].map(kind=>({id:'legacy-visual-'+kind,title:kind,kind,color:'#284153',mockupBackgroundColor:'#e74ea5',price:29,sizes:['S','M'],artworkUrl:artwork,backArtworkUrl:artwork,placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},backPlacement:{x:.3,y:.25,width:.4,height:.5,rotation:0},exportWidth:1800,exportHeight:2400,createdAt:'2026-01-01T00:00:00.000Z',status:'draft'}));
 for(const p of oldProducts)records.set('products:'+p.id,p);
 const store={list:async(c)=>[...records].filter(([k])=>k.startsWith(c+':')).map(([,v])=>structuredClone(v)),get:async(c,id)=>structuredClone(records.get(c+':'+id)),upsert:async(c,p)=>{records.set(c+':'+p.id,structuredClone(p));return p;}};
 await migrateCatalog(store);await migrateCatalog(store);
 const results=[];
 for(const old of oldProducts)for(const view of old.kind==='poster'?['front']:['front','back']) {
  const migrated=await store.get('products',old.id);
  const before=await renderProductMockup(old,{view,maxDimension:640});
  const after=await renderProductMockup(migrated,{view,maxDimension:640});
  const a=before.getContext('2d').getImageData(0,0,before.width,before.height).data;
  const b=after.getContext('2d').getImageData(0,0,after.width,after.height).data;
  let max=0,changed=0;for(let i=0;i<a.length;i++){const diff=Math.abs(a[i]-b[i]);max=Math.max(max,diff);if(diff>1)changed++;}
  if(changed)throw new Error(old.kind+' '+view+' changed '+changed+' channels; max '+max);
  results.push({kind:old.kind,view,max,changed});
 }
 return {results,products:(await store.list('products')).length};
})().then(result=>window.__catalogMigrationQA={status:'done',result},error=>window.__catalogMigrationQA={status:'failed',error:error.message});
'Catalog migration visual verification started';
