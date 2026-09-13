window.__backgroundQA={status:'running'};
(async()=>{
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 const {getSurfaceConfig}=await import('/src/lib/product-surfaces.mjs');
 const state=await fetch('/api/state').then(r=>r.json());
 const results=[],images=[];
 const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
 const read=c=>c.getContext('2d',{willReadFrequently:true}).getImageData(0,0,c.width,c.height).data;
 async function layer(url,view){const image=new Image();image.src=url;await image.decode();const c=document.createElement('canvas');c.width=c.height=1024;c.getContext('2d').drawImage(image,view==='back'?1024:0,0,1024,1024,0,0,1024,1024);return read(c)}
 for(const p of state.products.filter(p=>p.id.startsWith('qa-photo-')&&p.kind!=='poster'))for(const view of ['front','back']){
  const surface=getSurfaceConfig(p.kind,view);
  const [optical,coverage,shadow]=await Promise.all([layer(surface.materialLayerUrl,view),layer(surface.coverageLayerUrl,view),layer(surface.shadowLayerUrl,view)]);
  for(const color of ['#24394a','#ad3b35'])for(const background of ['#ffffff','#0c0f14','#ef4bbb','#22d3aa']){
   const canvas=await renderProductMockup({...p,color,mockupBackgroundColor:background,artworkUrl:'',backArtworkUrl:''},{view,maxDimension:1024});
   const actual=read(canvas),base=rgb(color),bg=rgb(background);let maxError=0,partial=0,outside=0;
   for(let i=0;i<actual.length;i+=4){const m=coverage[i+3]/255,a=optical[i+3]/255,s=shadow[i+3]/255;if(m>0&&m<.95)partial++;if(m===0)outside++;
    for(let ch=0;ch<3;ch++){const product=base[ch]*(1-a)+optical[i+ch]*a;const expected=product*m+bg[ch]*(1-s)*(1-m);maxError=Math.max(maxError,Math.abs(actual[i+ch]-expected));}
    if(actual[i+3]!==255)throw new Error('Final background not opaque');
   }
   if(maxError>2.1||partial<50||outside<10000)throw new Error(JSON.stringify({kind:p.kind,view,color,background,maxError,partial,outside}));
   results.push({kind:p.kind,view,color,background,maxError,partial,outside});
   if(view==='front'&&color==='#24394a'&&['#ef4bbb','#0c0f14','#ffffff'].includes(background))images.push({kind:p.kind,background,image:canvas.toDataURL('image/png')});
  }
 }
 const poster=state.products.find(p=>p.id==='qa-photo-poster');for(const bg of ['#ffffff','#ef4bbb']){const c=await renderProductMockup({...poster,mockupBackgroundColor:bg},{maxDimension:320});const d=read(c);if(rgb(bg).some((v,i)=>v!==d[i]))throw new Error('Poster background did not change');}
 return {results,images,posterBackground:true};
})().then(result=>window.__backgroundQA={status:'done',result},error=>window.__backgroundQA={status:'failed',error:error.message});
'Background QA started';
