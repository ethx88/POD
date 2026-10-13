// Disposable app renderer/WebP evidence; source visual review remains a separate gate.
const {app, BrowserWindow}=require('electron');
const fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const sharp=require('sharp');
const output=path.resolve('artifacts/hard-products/round19-bowl');
app.whenReady().then(async()=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'pod-bowl-r2-'));
  try {
    await fs.mkdir(output,{recursive:true});
    await fs.writeFile(path.join(output,'index.html'),'<!doctype html><title>Pet bowl revision renderer QA</title>');
    const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});
    await win.loadURL((process.env.POD_QA_URL||'http://127.0.0.1:5197')+'/artifacts/hard-products/round19-bowl/index.html');
    const records=await win.webContents.executeJavaScript(`(async()=>{
      const {renderProductMockup}=await import('/src/lib/product-mockup.ts');
      const {canvasToBlob}=await import('/src/lib/mockup-renderer.ts');
      const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
      const type=createProductType('pet-bowl','qa-bowl-r2','QA bowl');
      if(type.templateAssetRevision!=='pet-bowl-r2')throw Error('New bowl lacks immutable revision');
      const ink=document.createElement('canvas');ink.width=900;ink.height=160;const c=ink.getContext('2d');
      c.fillStyle='#f1b938';c.fillRect(0,0,900,160);c.fillStyle='#193b65';c.font='bold 70px sans-serif';c.fillText('WRAP 123',40,110);
      const product=createCatalogProduct(type,{id:'qa-bowl-design',title:'QA',imageUrl:ink.toDataURL()},{id:'qa-bowl'});
      const records=[];
      for(const color of ['#ffffff','#d83b42','#172231','#000000'])for(const background of ['#e8e6e2','#222222','#2456a0','#b96b28'])for(const view of ['front','back']){
        const p=structuredClone(product);p.color=color;p.mockupBackgroundColor=background;
        p.catalog.typeSnapshot.colors.find(c=>c.id===p.catalog.selectedColorId).hex=color;
        for(const variant of p.catalog.variants)if(variant.colorId===p.catalog.selectedColorId)variant.colorHex=color;
        const canvas=await renderProductMockup(p,{view,strict:true});
        const blob=await canvasToBlob(canvas,'image/webp',.92);const decoded=await createImageBitmap(blob);
        if(decoded.width!==1024||decoded.height!==1024)throw Error('Invalid WebP dimensions');decoded.close();
        const webp=await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(blob);});
        records.push({view,color,background,key:view+'-'+color.slice(1)+'-'+background.slice(1),png:canvas.toDataURL('image/png'),webp});
      }
      return records;
    })()`);
    const summary=[],tiles=[];
    for(let i=0;i<records.length;i++){
      const {png,webp,...item}=records[i];
      for(const [format,data]of Object.entries({png,webp})){
        const bytes=Buffer.from(data.split(',')[1],'base64');await fs.writeFile(path.join(output,item.key+'.'+format),bytes);
        item[format+'Sha256']=crypto.createHash('sha256').update(bytes).digest('hex');
      }
      const pngBytes=Buffer.from(png.split(',')[1],'base64'),webpBytes=Buffer.from(webp.split(',')[1],'base64');
      const a=await sharp(pngBytes).removeAlpha().raw().toBuffer(),b=await sharp(webpBytes).removeAlpha().raw().toBuffer();
      let error=0;for(let j=0;j<a.length;j++)error+=Math.abs(a[j]-b[j]);item.webpMeanError=error/a.length;
      if(item.webpMeanError>4)throw Error('WebP pixels differ materially');
      tiles.push({input:await sharp(pngBytes).resize(256,256).toBuffer(),left:(i%8)*256,top:Math.floor(i/8)*256});summary.push(item);
    }
    for(let i=0;i<summary.length;i+=2)if(summary[i].pngSha256===summary[i+1].pngSha256||summary[i].webpSha256===summary[i+1].webpSha256)throw Error('Front/back renderer evidence must capture different native views');
    await sharp({create:{width:2048,height:1024,channels:4,background:'#dddddd'}}).composite(tiles).png().toFile(path.join(output,'contact-sheet.png'));
    await fs.writeFile(path.join(output,'evidence.json'),JSON.stringify({revision:'pet-bowl-r2',records:summary},null,2)+'\n');
    console.log(JSON.stringify({renders:summary.length,output,maxWebpMeanError:Math.max(...summary.map(r=>r.webpMeanError))}));win.destroy();
  } finally {await fs.rm(profile,{recursive:true,force:true});app.quit();}
}).catch(error=>{console.error(error);app.exit(1);});
