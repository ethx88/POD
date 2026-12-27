// Disposable real Canvas compositor fixture. Invoked by the focused Node test.
const {app, BrowserWindow} = require('electron');
const fs = require('node:fs/promises');
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({show: false, webPreferences: {sandbox: true, contextIsolation: true}});
    await win.loadURL(process.env.POD_LIFESTYLE_QA_URL);
    const output = await win.webContents.executeJavaScript(`(async () => {
      // Use the same font files as the desktop entry. Fallback serif metrics
      // vary by OS and can hide manual or automatic contrast regressions.
      for(const weight of [400,700]) {
        const face=new FontFace('Be Vietnam Pro','url(/node_modules/@fontsource/be-vietnam-pro/files/be-vietnam-pro-latin-'+weight+'-normal.woff2)',{weight:String(weight)});
        document.fonts.add(await face.load());
      }
      const {prepareCatalogLifestyleArtwork,createCatalogLifestyleRecipe}=await import('/src/lib/lifestyle-catalog.ts');
      const {renderMockup}=await import('/src/lib/mockup-renderer.ts');
      const {createProductType,createCatalogProduct}=await import('/shared/catalog.mjs');
      const {updateCalendarYear}=await import('/shared/calendar.mjs');
      const solid=(color)=>{const c=document.createElement('canvas');c.width=c.height=40;c.getContext('2d').fillStyle=color;c.getContext('2d').fillRect(0,0,40,40);return c.toDataURL()};
      const red=solid('#ff0000'),green=solid('#00ff00'),blue=solid('#0000ff'),yellow=solid('#ffff00');
      const type=createProductType('tshirt','lifestyle-type','Lifestyle');
      for(const surface of type.surfaces){surface.widthMm=surface.heightMm=100;surface.dpi=100;surface.safeInsetMm=0;}
      const product=createCatalogProduct(type,{id:'design',title:'Lifestyle',imageUrl:red},{id:'lifestyle-product'});
      product.slots=[{id:'personal-name',label:'Tên',type:'text',required:false,x:.1,y:.1,width:.4,height:.1}];
      const color=product.catalog.selectedColorId;
      const front=product.catalog.layouts[0],back=product.catalog.layouts[1];
      const img=(id,src,x,y,w,h,extra={})=>({id,name:id,type:'image',visible:true,locked:false,src,x,y,width:w,height:h,rotation:0,...extra});
      front.layers=[img('base',red,.1,.1,.4,.4),img('top',green,.3,.3,.4,.4),{id:'text',name:'Text',type:'text',visible:true,locked:true,text:'Tên riêng',font:'Be Vietnam Pro',weight:400,sizePt:18,color:'#222222',align:'left',tracking:0,x:.1,y:.75,width:.8,height:.2,rotation:0},img('hidden',blue,0,0,1,1,{visible:false})];
      front.colorArtworks={[color]:yellow};
      back.layers=[img('back',blue,.1,.1,.8,.8)];
      const photo=document.createElement('canvas');photo.width=photo.height=400;photo.getContext('2d').fillStyle='#dddddd';photo.getContext('2d').fillRect(0,0,400,400);
      const composition={backgroundUrl:photo.toDataURL(),backgroundName:'Fixture',quad:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],texture:0,shadow:0,opacity:100,displacement:0};
      const recipe=createCatalogLifestyleRecipe(product,'front',composition);
      const render=async(p,view,surfaceId)=>{const art=await prepareCatalogLifestyleArtwork(p,view,surfaceId);const c=renderMockup({background:photo,backgroundWidth:400,backgroundHeight:400,artwork:art.image,artworkWidth:art.width,artworkHeight:art.height,...composition,maxDimension:400});return c.toDataURL()};
      const images={front:await render(product,'front'),back:await render(product,'back')};
      const reopened=JSON.parse(JSON.stringify(recipe));images.reopened=await render(reopened.product,reopened.view);
      product.catalog.layouts[0].layers[2].text='Changed current';
      images.snapshot=await render(recipe.product,'front');
      const textOnly=structuredClone(recipe.product);textOnly.artworkUrl='';textOnly.catalog.layouts[0].layers=[textOnly.catalog.layouts[0].layers[2]];delete textOnly.catalog.layouts[0].colorArtworks;
      images.textOnly=await render(textOnly,'front');
      const broken=structuredClone(recipe.product);broken.catalog.layouts[0].layers[1].src='/missing-lifestyle-source.png';
      let rejected=false;try{await render(broken,'front')}catch{rejected=true}if(!rejected)throw Error('Broken layer did not fail export');
      const mug=createCatalogProduct(createProductType('mug','lifestyle-wrap','Wrap'),{id:'design',title:'Wrap',imageUrl:red},{id:'lifestyle-wrap-product'});
      const surface=mug.catalog.typeSnapshot.surfaces[0];surface.widthMm=200;surface.heightMm=100;surface.dpi=100;surface.safeInsetMm=surface.handleGapMm=0;
      const layout=mug.catalog.layouts[0];layout.layers=[img('wrap',green,.05,.1,.3,.8)];layout.mode='opposed';
      images.wrapFront=await render(mug,'front');images.wrapBack=await render(mug,'back');
      const backpack=createCatalogProduct(createProductType('backpack','lifestyle-panels','Panels'),{id:'design',title:'Panels',imageUrl:red},{id:'lifestyle-panels-product'});
      backpack.catalog.layouts[0].layers=[img('main',red,.1,.1,.8,.8)];
      backpack.catalog.layouts[1].layers=[img('pocket',blue,.1,.1,.8,.8)];
      backpack.catalog.selectedSurfaceId='front-pocket';
      const panelRecipe=createCatalogLifestyleRecipe(backpack,'front',composition);
      images.pocket=await render(backpack,'front');images.main=await render(backpack,'front','main-panel');
      backpack.catalog.selectedSurfaceId='main-panel';
      images.pocketReopened=await render(panelRecipe.product,panelRecipe.view,panelRecipe.surfaceId);
      const automatic=structuredClone(textOnly);
      automatic.color='#ffffff';automatic.catalog.variants.filter(v=>v.colorId===automatic.catalog.selectedColorId).forEach(v=>v.colorHex='#000000');
      automatic.catalog.layouts[0].layers=[{...automatic.catalog.layouts[0].layers[0],text:'AUTO',autoContrast:true,color:'#292d27'}, {...automatic.catalog.layouts[0].layers[0],id:'manual',text:'MANUAL',color:'#ff0000',autoContrast:false,y:.5}];
      images.autoContrast=await render(automatic,'front');
      const calendarType=createProductType('calendar','lifestyle-calendar','Calendar');calendarType.calendarYear=2028;
      const calendar=createCatalogProduct(calendarType,{id:'design',title:'Calendar',imageUrl:red},{id:'lifestyle-calendar-product'});
      calendar.catalog.selectedSurfaceId='month-02';calendar.color='#ffffff';
      calendar.catalog.variants.filter(v=>v.colorId===calendar.catalog.selectedColorId).forEach(v=>v.colorHex='#000000');
      const february=calendar.catalog.layouts.find(l=>l.surfaceId==='month-02');
      february.layers.push({id:'manual-overlay',name:'Manual overlay',type:'text',visible:true,locked:false,text:'CUSTOM',font:'Be Vietnam Pro',weight:700,sizePt:22,color:'#0000ff',align:'center',tracking:0,x:.1,y:.4,width:.8,height:.1,rotation:0});
      const calendarRecipe=createCatalogLifestyleRecipe(calendar,'front',composition);
      images.month02=await render(calendar,'front');images.cover=await render(calendar,'front','cover');
      calendar.catalog=updateCalendarYear(calendar.catalog,2029);
      images.month02Reopened=await render(calendarRecipe.product,calendarRecipe.view,calendarRecipe.surfaceId);
      let invalidCalendarRejected=false;try{await prepareCatalogLifestyleArtwork(calendar,'back','month-02')}catch{invalidCalendarRejected=true;}
      return {recipe,panelRecipe,calendarRecipe,images,source:red,missingLayerRejected:rejected,invalidCalendarRejected};
    })()`);
    await fs.writeFile(process.env.POD_LIFESTYLE_QA_RESULT, JSON.stringify(output));
    app.quit();
  } catch (error) {console.error(error); app.exit(1);}
});
