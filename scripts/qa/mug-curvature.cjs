// Run with Vite on port 5193: npx electron scripts/qa/mug-curvature.cjs
const {app, BrowserWindow} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const profile = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'pod-mug-qa-'));
const output = path.resolve('artifacts/mug-curvature');
app.setPath('userData', profile);
app.on('will-quit', () => require('node:fs').rmSync(profile, {recursive:true,force:true}));
app.whenReady().then(async () => {
  try {
    await fs.mkdir(output, {recursive: true});
    await fs.writeFile(path.join(output, 'index.html'), '<!doctype html><title>Mug projection QA</title>');
    const win = new BrowserWindow({show:false, webPreferences:{sandbox:true,contextIsolation:true}});
    await win.loadURL('http://127.0.0.1:5193/artifacts/mug-curvature/index.html');
    const results = await win.webContents.executeJavaScript(`(async () => {
      const {renderProductMockup} = await import('/src/lib/product-mockup.ts');
      const {canvasToBlob} = await import('/src/lib/mockup-renderer.ts');
      const {createProductType,createCatalogProduct} = await import('/shared/catalog.mjs');
      const a=document.createElement('canvas');a.width=1000;a.height=800;
      const c=a.getContext('2d');c.fillStyle='#f9ce55';c.fillRect(0,0,1000,800);
      c.strokeStyle='#19385c';c.lineWidth=9;
      for(let x=0;x<=1000;x+=100){c.beginPath();c.moveTo(x,0);c.lineTo(x,800);c.stroke();}
      for(let y=0;y<=800;y+=100){c.beginPath();c.moveTo(0,y);c.lineTo(1000,y);c.stroke();}
      c.fillStyle='#ffffff';c.fillRect(100,300,800,200);c.fillStyle='#132b44';c.font='bold 90px sans-serif';c.textAlign='center';c.fillText('MUG  ABC  123',500,435);
      const url=a.toDataURL();
      const results=[];
      for(const mode of ['legacy','continuous','opposed']) {
        let product={id:'qa-mug',kind:'mug',color:'#ffffff',artworkUrl:url,backArtworkUrl:url,placement:{x:.03,y:.03,width:.94,height:.94,rotation:0},exportWidth:1000,exportHeight:800};
        if(mode!=='legacy') {
          product=createCatalogProduct(createProductType('mug','qa-type','QA'),{id:'qa-design',title:'QA',imageUrl:url},{id:'qa-mug'});
          const l=product.catalog.layouts[0];l.mode=mode;l.placement=mode==='continuous'?{x:.02,y:.08,width:.96,height:.84,rotation:0}:{x:.03,y:.1,width:.42,height:.8,rotation:0};
        }
        for(const color of ['#ffffff','#171b24','#cf3333','#24314b'])for(const view of ['front','back']) {
          product.color=color;product.mockupBackgroundColor=({'#ffffff':'#294858','#171b24':'#ead8bd','#cf3333':'#eeeeee','#24314b':'#252525'})[color];
          if(product.catalog)for(const v of product.catalog.variants)v.colorHex=color;
          const canvas=await renderProductMockup(product,{view,maxDimension:2048,strict:true});
          let ringBowPixels;
          if(mode==='legacy') {
            const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
            const left=view==='front'?.18:.43;
            const firstInk=(fraction)=>{
              const x=Math.round((left+.4*fraction)*canvas.width);
              for(let y=Math.round(.28*canvas.height);y<.5*canvas.height;y++) {
                const i=(y*canvas.width+x)*4;
                if(pixels[i]>100 && pixels[i+1]>80 && pixels[i+2]<pixels[i+1]*.65)return y;
              }
              throw Error('No yellow ink at '+fraction);
            };
            ringBowPixels=firstInk(.46)-(firstInk(.14)+firstInk(.86))/2;
            if(ringBowPixels<4)throw Error('Mug horizontal ring is still flat: '+ringBowPixels);
          }
          const blob=await canvasToBlob(canvas,'image/webp',.92);
          const image=await createImageBitmap(blob);
          if(image.width!==canvas.width||image.height!==canvas.height)throw Error('Export dimensions differ');
          const decoded=document.createElement('canvas');decoded.width=image.width;decoded.height=image.height;
          decoded.getContext('2d').drawImage(image,0,0);
          const original=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
          const exported=decoded.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
          let error=0;for(let i=0;i<original.length;i++)if(i%4!==3)error+=Math.abs(original[i]-exported[i]);
          const exportMeanError=error/(canvas.width*canvas.height*3);
          if(exportMeanError>4)throw Error('WebP differs from preview: '+exportMeanError);
          results.push({name:mode+'-'+view+'-'+color.slice(1),width:canvas.width,height:canvas.height,ringBowPixels,exportMeanError,png:canvas.toDataURL(),webp:await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(blob)})});
        }
      }
      return results;
    })()`);
    for(const r of results)for(const format of ['png','webp'])await fs.writeFile(path.join(output,`${r.name}.${format}`),Buffer.from(r[format].split(',')[1],'base64'));
    await fs.writeFile(path.join(output,'results.json'),JSON.stringify(results.map(({png,webp,...r})=>r),null,2));
    console.log(JSON.stringify({renders:results.length,output}));app.quit();
  } catch(e) {console.error(e);app.exit(1);}
});
