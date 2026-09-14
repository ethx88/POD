window.__catalogQA={status:'running'};
(async()=>{
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 const state=await fetch('/api/state').then(r=>r.json());
 const products=state.products.filter(p=>p.catalog);
 const outputs=[];
 for(const original of products){
  for(const view of original.kind==='poster'?['front']:['front','back']){
   for(const background of ['#ffffff','#12141a','#df4394']){
    const product=structuredClone(original);product.mockupBackgroundColor=background;
    const canvas=await renderProductMockup(product,{view,maxDimension:640});
    const ctx=canvas.getContext('2d',{willReadFrequently:true});const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const expected=[1,3,5].map(i=>parseInt(background.slice(i,i+2),16));
    if(expected.some((v,i)=>data[i]!==v))throw new Error('Background corner mismatch '+original.kind);
    if([...Array(data.length/4)].some((_,i)=>data[i*4+3]!==255))throw new Error('Non-opaque export');
    outputs.push({productId:original.id,kind:original.kind,view,background,width:canvas.width,height:canvas.height,webp:canvas.toDataURL('image/webp',.92)});
   }
  }
 }
 const sameDesign=products.length>=3&&new Set(products.map(p=>p.designId)).size===1;
 if(!sameDesign)throw new Error('Missing multi-product design evidence');
 return {outputs,products:products.map(p=>({id:p.id,kind:p.kind,designId:p.designId,revision:p.revision,variants:p.catalog.variants.length,typeId:p.catalog.typeId})),sameDesign};
})().then(result=>window.__catalogQA={status:'done',result},error=>window.__catalogQA={status:'failed',error:error.message});
'Catalog render verification started';
