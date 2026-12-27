const {app}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pod-visual-'));
app.setPath('userData',dir);
process.env.POD_DOWNLOAD_DIR=dir;
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const {startServer}=await import('../server/index.mjs');
  const {render}=require('../electron/render.cjs');
  const server=await startServer({dataDir:dir,staticDir:path.resolve('dist')});
  const origin='http://127.0.0.1:'+server.port;
  try {
    const post=async(route,body)=>{
      const result=await fetch(origin+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      const json=await result.json();
      if(!result.ok) throw Error(json.error);
      return json;
    };
    const png=await require('sharp')('public/samples/bloom.svg').png().toBuffer();
    const asset=await post('/api/assets',{name:'bloom.png',dataUrl:'data:image/png;base64,'+png.toString('base64')});
    await post('/api/records/designs',{id:'sample',imageUrl:'/assets/'+asset.id,title:'Hoa',tags:[]});
    const {products,errors}=await post('/api/catalog/batch',{designId:'sample',batchId:'batch',items:[
      {typeId:'generic-laundry-hamper',productId:'hamper'},{typeId:'generic-mug',productId:'mug'}
    ]});
    if(errors.length) throw Error(JSON.stringify(errors));
    for(const product of products) for(const view of ['front','back']){
      const result=await render(origin,product,view,true);
      if(!result.saved) throw Error('Missing export');
    }
    console.log(dir,fs.readdirSync(dir).filter(name=>name.endsWith('.webp')));
  } finally {await server.close();}
}).then(()=>app.quit(),e=>{console.error(e);app.exit(1)});
