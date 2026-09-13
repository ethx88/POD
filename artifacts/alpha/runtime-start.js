window.__photoQA = {status:"running"};
(async()=>{
  const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
  const {getSurfaceConfig,inverseBilinear}=await import('/src/lib/product-surfaces.mjs');
  const state=await fetch('/api/state').then(r=>r.json());
  const results=[];
  const pixels=c=>c.getContext('2d',{willReadFrequently:true}).getImageData(0,0,c.width,c.height).data;
  for(const product of state.products.filter(p=>p.id.startsWith('qa-photo-'))){
    for(const view of ['front','back']){
      const start=performance.now();
      const image=await renderProductMockup(product,{view,maxDimension:887});
      const blank=await renderProductMockup({...product,artworkUrl:'',backArtworkUrl:''},{view,maxDimension:887});
      const a=pixels(image),b=pixels(blank);
      let changed=0,outside=0;
      const quad=product.kind==='poster'?null:getSurfaceConfig(product.kind,view).quad;
      for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
        const i=(y*image.width+x)*4;
        if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])<5)continue;
        changed++;
        if(quad&&!inverseBilinear(quad,(x+.5)/image.width,(y+.5)/image.height))outside++;
      }
      if(!changed||outside)throw new Error(product.kind+' '+view+' invalid ink bounds: '+JSON.stringify({changed,outside}));
      results.push({kind:product.kind,view,width:image.width,height:image.height,changed,outside,ms:Math.round(performance.now()-start),image:image.toDataURL('image/png')});
    }
    if(product.kind!=='poster'){
      const dark=await renderProductMockup({...product,color:'#24394a'},{view:'front',maxDimension:887});
      const white=await renderProductMockup({...product,color:'#ffffff'},{view:'front',maxDimension:887});
      const d=pixels(dark),w=pixels(white);
      const corner=(20*dark.width+20)*4;
      const hole=product.kind==='mug'?[.80,.48]:product.kind==='tote'?[.50,.20]:null;
      if(hole){const i=(Math.floor(hole[1]*dark.height)*dark.width+Math.floor(hole[0]*dark.width))*4;if(d.slice(i,i+4).some((v,j)=>v!==w[i+j]))throw new Error('Handle opening recolored: '+product.kind);}
      if(d.slice(corner,corner+4).some((v,i)=>v!==w[corner+i]))throw new Error('Background recolored: '+product.kind);
      const emptyBack=await renderProductMockup({...product,backArtworkUrl:''},{view:'back',maxDimension:320});
      const blankBack=await renderProductMockup({...product,artworkUrl:'',backArtworkUrl:''},{view:'back',maxDimension:320});
      if(emptyBack.toDataURL()!==blankBack.toDataURL())throw new Error('Front artwork leaked into back: '+product.kind);
      results.push({kind:product.kind,view:'dark-front',backgroundUnchanged:true,handleOpeningUnchanged:hole?true:null,noBackFallback:true,image:dark.toDataURL('image/png')});
    }
  }
  return {results,glbRequests:performance.getEntriesByType('resource').filter(r=>/\.glb(?:\?|$)/.test(r.name)).length};
})().then(result=>{window.__photoQA={status:"done",result}},error=>{window.__photoQA={status:"failed",error:error.message}});
"started"