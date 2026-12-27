const {app,BrowserWindow,safeStorage,shell,dialog}=require('electron');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {readRouteState,sanitizeRouteHash,writeRouteState}=require('./route-state.cjs');
const {childWindowUrl,shellWindowUrl}=require('./window-url.cjs');
const {initializeStorefrontFonts}=require('./storefront-fonts.cjs');
let service;
let workspace;
const nativeMode = process.platform === 'win32' && process.env.POD_EDITOR_ONLY !== '1';
const session = require('node:crypto').randomUUID();
let storefrontFonts;
let closing=false;
let routeWrite=Promise.resolve();
async function secureOperation(operation) {
  let timer;
  try {
    return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('Kho bảo mật chưa phản hồi. Kiểm tra quyền truy cập Keychain hoặc kho credential hệ điều hành rồi thử lại.'),{status:503})),15000);})]);
  } finally { clearTimeout(timer); }
}
app.setName(process.defaultApp?'POD Studio Dev':'POD Studio Personal');
if(process.env.POD_DATA_DIR) app.setPath('userData',path.resolve(process.env.POD_DATA_DIR));
if(process.env.POD_DEBUG_PORT && /^\d+$/.test(process.env.POD_DEBUG_PORT)) app.commandLine.appendSwitch('remote-debugging-port',process.env.POD_DEBUG_PORT);
if(!app.requestSingleInstanceLock()) app.quit();
app.whenReady().then(async()=>{
  storefrontFonts=await initializeStorefrontFonts({appPath:app.getAppPath()});
  const {startServer}=await import(pathToFileURL(path.join(__dirname,'../server/index.mjs')).href);
  service=await startServer({workspace:nativeMode ? {session,open:openTool,render:(...args)=>require('./render.cjs').render(origin,...args)} : undefined,port:0,host:'127.0.0.1',dataDir:app.getPath('userData'),staticDir:path.join(__dirname,'../dist'),encrypt:s=>secureOperation(async()=>{
    if(!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Kho bảo mật hệ điều hành chưa sẵn sàng.');
    return (await safeStorage.encryptStringAsync(s)).toString('base64');
  }),decrypt:s=>secureOperation(async()=>(await safeStorage.decryptStringAsync(Buffer.from(s,'base64'))).result)});
  const origin=`http://127.0.0.1:${service.port}`;
  const routeStatePath=path.join(app.getPath('userData'),'route-state');
  const routeHash=await readRouteState(routeStatePath);
  function openTool(hash) {
    hash = sanitizeRouteHash(hash);
    const win=new BrowserWindow({width:1440,height:960,minWidth:1050,minHeight:700,title:'POD Studio',backgroundColor:'#eeede7',titleBarStyle:'hiddenInset',trafficLightPosition:{x:21,y:20},webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
    win.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
    if(process.env.POD_DOWNLOAD_DIR) {
      const directory=path.resolve(process.env.POD_DOWNLOAD_DIR);
      require('node:fs').mkdirSync(directory,{recursive:true});
      win.webContents.session.on('will-download',(_event,item)=>item.setSavePath(path.join(directory,path.basename(item.getFilename()))));
    }
    win.webContents.setWindowOpenHandler(({url})=>{try { const u=new URL(url); if(u.origin===origin) { const child=new BrowserWindow({width:1100,height:850,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}}); child.loadURL(childWindowUrl(url)); } else if(u.protocol==='https:') shell.openExternal(url); } catch {} return {action:'deny'};});
    win.webContents.on('will-navigate',(event,url)=>{if(new URL(url).origin!==origin)event.preventDefault();});
    win.webContents.on('did-navigate-in-page',(_event,url,isMainFrame)=>{
      if(!isMainFrame)return;
      let parsed;
      try{parsed=new URL(url);}catch{return;}
      if(parsed.origin!==origin)return;
      const nextHash=sanitizeRouteHash(parsed.hash);
      routeWrite=routeWrite.then(()=>writeRouteState(routeStatePath,nextHash)).catch(error=>console.error('POD Studio route save failed:',error.message));
    });
    win.loadURL(shellWindowUrl(origin,hash,process.platform));
    return win;
  }
  if (nativeMode) {
    const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(),'release');
    const runner = path.join(root,'workspace','POD Studio','POD Studio.exe');
    workspace = require('node:child_process').spawn(runner, [], {
      env: {...process.env, POD_WORKSPACE_ORIGIN:origin, POD_WORKSPACE_SESSION:session},
      stdio:'inherit'
    });
    workspace.once('error', error => {
      dialog.showErrorBox('POD Studio',error.message);
      app.quit();
    });
    workspace.once('exit', () => {
      workspace = undefined;
      if (!BrowserWindow.getAllWindows().length) app.quit();
    });
    app.on('second-instance',()=>openTool(routeHash));
    return;
  }
  const win = openTool(routeHash);
  app.on('second-instance',()=>{if(win.isMinimized())win.restore();win.focus();});
}).catch(error=>{console.error('POD Studio startup failed:',error.message);dialog.showErrorBox('Không thể mở POD Studio',error.message);app.quit();});
app.on('window-all-closed',()=>{if (!workspace) app.quit();});
app.on('before-quit',event=>{
  if(workspace) workspace.kill();
  if((service||storefrontFonts)&&!closing){event.preventDefault();closing=true;Promise.all([service?.close(),routeWrite]).finally(()=>storefrontFonts?.cleanup()).finally(()=>app.quit());}
});
