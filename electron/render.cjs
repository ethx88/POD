const {BrowserWindow, dialog, app} = require('electron');
const path = require('node:path');
const {writeFile} = require('node:fs/promises');

// Reuse the editor's Canvas compositor and its fonts without starting a second editor.
async function render(origin, product, view, save) {
  const worker = new BrowserWindow({show:false,webPreferences:{
    contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false
  }});
  worker.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  worker.webContents.on('will-navigate', event=>event.preventDefault());
  let bytes;
  try {
    await worker.loadURL(origin+'/?render-only=1');
    const args = JSON.stringify([product,view]);
    const encoded = await worker.webContents.executeJavaScript('window.renderWorkspace(...'+args+')');
    if (!encoded.startsWith('data:image/webp;base64,')) throw Error('WebP unavailable');
    bytes = Buffer.from(encoded.split(',')[1],'base64');
  } finally {worker.destroy();}
  if (save) {
    const name = 'POD-'+view+'-'+Date.now()+'.webp';
    const file = process.env.POD_DOWNLOAD_DIR ? path.join(process.env.POD_DOWNLOAD_DIR,name) :
      (await dialog.showSaveDialog({defaultPath:path.join(app.getPath('downloads'),name),
        filters:[{name:'WebP',extensions:['webp']}]})).filePath;
    if (file) await writeFile(file,bytes,{flag:'wx'});
    return {saved:Boolean(file)};
  }
  return {bytes};
}
module.exports={render};
