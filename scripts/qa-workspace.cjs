const {app}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
app.setPath('userData',fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pod-nsh-runner-')));
app.on('window-all-closed',()=>{});
app.whenReady().then(()=>import('./qa-native.mjs')).then(()=>app.quit(),e=>{console.error(e);app.exit(1);});
