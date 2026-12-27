// Renderer/export acceptance, complementary to interactive app acceptance.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises');const path=require('node:path');
const profile=path.resolve('artifacts/combined-qa/electron-data');
app.setPath('userData',profile);
const output=path.resolve('artifacts/combined-qa/render');

app.whenReady().then(async()=>{try {
 await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'index.html'),'<!doctype html><title>Expansion render acceptance</title>');
 const server=await (await import('vite')).createServer({server:{host:'127.0.0.1',port:53917,strictPort:true}});await server.listen();
 const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,sandbox:true,contextIsolation:true}});
 await win.loadURL('http://127.0.0.1:53917/artifacts/combined-qa/render/index.html');
 const kinds=await win.webContents.executeJavaScript("import('/shared/product-kinds.mjs').then(m=>m.PRODUCT_KINDS)");
 const results=[];
 for(const kind of kinds){
 try {const records=await win.webContents.executeJavaScript(`(async()=>{
 const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
 const {canvasToBlob}=await import('/src/lib/mockup-renderer.ts');
 const {createCatalogProduct}=await import('/shared/catalog.mjs');
 const {resolvePrintSurface}=await import('/shared/print-layout.mjs');
 const kind=${JSON.stringify(kind)};
 const type=(await import('/shared/catalog.mjs')).createSeedProductTypes().find(t=>t.id==='generic-'+kind);if(type.kind!==kind)throw Error('selection');
 const drawing=document.createElement('canvas');drawing.width=1000;drawing.height=1000;
 const ctx=drawing.getContext('2d');ctx.fillStyle='#ffce48';ctx.fillRect(0,0,1000,1000);ctx.strokeStyle='#193b65';ctx.lineWidth=10;
 for(let i=0;i<=1000;i+=100){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i,1000);ctx.stroke();ctx.beginPath();ctx.moveTo(0,i);ctx.lineTo(1000,i);ctx.stroke();}
 ctx.fillStyle='white';ctx.fillRect(80,330,840,300);ctx.fillStyle='#193b65';ctx.font='bold 130px sans-serif';ctx.textAlign='center';ctx.fillText('ABC 123',500,520);
 const product=createCatalogProduct(type,{id:'qa-design',title:'QA',imageUrl:drawing.toDataURL()},{id:'qa-'+kind});
 for(const layout of product.catalog.layouts){layout.artworkUrl=drawing.toDataURL();layout.placement={x:.06,y:.06,width:.88,height:.88,rotation:0};layout.mode='continuous';}
 const out=[];
 for(const color of ['#ffffff','#172231','#b5162b','#101010'])for(const view of ['front','back']){
 product.color=color;product.mockupBackgroundColor=({'#ffffff':'#222222','#172231':'#ef8928','#b5162b':'#007599','#101010':'#eeeae3'})[color];
 for(const v of product.catalog.variants)v.colorHex=color;
 const canvas=await renderProductMockup(product,{view,maxDimension:2048,strict:true});
 const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
 if(kind!=='poster'&&(canvas.width!==1024||canvas.height!==1024))throw Error('Incorrect native stage size');
 let inkPixels=0,transparentPixels=0;
 for(let i=0;i<pixels.length;i+=4){if(pixels[i+3]!==255)transparentPixels++;if(pixels[i]>150&&pixels[i+1]>95&&pixels[i+2]<pixels[i+1]*.63)inkPixels++;}
 if(transparentPixels)throw Error('Final export should be opaque');
 const printable=!!resolvePrintSurface(product.catalog,view);
 if(printable&&inkPixels<100)throw Error(kind+' '+view+' has no artwork');
 // Legacy back artwork must not leak into a non-printable catalog view.
 if(!printable){product.backArtworkUrl=drawing.toDataURL();const check=await renderProductMockup(product,{view,maxDimension:2048,strict:true});if(check.toDataURL()!==canvas.toDataURL())throw Error('Legacy back ink leaked');}
 const blob=await canvasToBlob(canvas,'image/webp',.92);const bitmap=await createImageBitmap(blob);
 if(bitmap.width!==canvas.width||bitmap.height!==canvas.height)throw Error('WebP dimensions differ');
 const decoded=document.createElement('canvas');decoded.width=bitmap.width;decoded.height=bitmap.height;decoded.getContext('2d').drawImage(bitmap,0,0);
 const comparison=decoded.getContext('2d').getImageData(0,0,bitmap.width,bitmap.height).data;
 let error=0;for(let i=0;i<pixels.length;i++)if(i%4!==3)error+=Math.abs(pixels[i]-comparison[i]);error/=canvas.width*canvas.height*3;
 if(error>4)throw Error('WebP differs from preview: '+error);
 out.push({kind,view,color,printable,width:canvas.width,height:canvas.height,inkPixels,exportMeanError:error,webp:await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(blob)})});
 }
 return out;
 })()`);
 for(const r of records){for(const format of ['webp'])await fs.writeFile(path.join(output,`${kind}-${r.view}-${r.color.slice(1)}.${format}`),Buffer.from(r[format].split(',')[1],'base64'));const {webp,...evidence}=r;results.push(evidence);}
 await fs.writeFile(path.join(output,'results.json'),JSON.stringify(results,null,2));console.log(kind+' rendered/exported 8 views');}catch(e){console.error(kind,e)}
 }
 await fs.writeFile(path.join(output,'results.json'),JSON.stringify(results,null,2)+'\n');win.destroy();await server.close();app.exit(results.length===408?0:1);
}catch(e){console.error(e);app.exit(1)}});
