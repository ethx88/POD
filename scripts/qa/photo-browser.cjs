const {app, BrowserWindow} = require('electron');
const path = require('node:path');
app.setPath('userData', path.resolve('artifacts/alpha/browser-data'));
app.commandLine.appendSwitch('remote-debugging-port', '9350');
app.whenReady().then(() => {
  const win = new BrowserWindow({width: 1440, height: 1000, webPreferences: {contextIsolation: true, nodeIntegration: false, sandbox: true}});
  win.loadURL('http://127.0.0.1:5173/');
});
app.on('window-all-closed', () => app.quit());
