import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {readRouteState,writeRouteState} from '../shared/route-state.cjs';
import {encrypt,decrypt} from './secure.mjs';
import {initializeStorefrontFonts} from './storefront-fonts.cjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const dataDir=path.resolve(process.env.POD_DATA_DIR || path.join(process.env.APPDATA,'POD Studio Personal'));
const downloads=process.env.POD_DOWNLOAD_DIR || path.join(os.homedir(),'Downloads');
const session=randomUUID();
const lock=createServer(socket=>socket.destroy());
const lockId=createHash('sha256').update(dataDir.toLowerCase()).digest('hex');
await new Promise((resolve,reject)=>lock.once('error',reject).listen('\\\\.\\pipe\\pod-studio-'+lockId,resolve));
process.chdir(root);
const fonts=await initializeStorefrontFonts({appPath:root});
const {startServer}=await import('../server/index.mjs');
const nativeRoute=path.join(dataDir,'nsh-route-state');
const resume=await readRouteState(await fs.access(nativeRoute).then(()=>nativeRoute,()=>path.join(dataDir,'route-state')));
let routeWrite=Promise.resolve();
const service=await startServer({dataDir,staticDir:path.join(root,'dist'),encrypt,decrypt,
  workspace:{session,route(hash){
    routeWrite=routeWrite.catch(()=>{}).then(()=>writeRouteState(nativeRoute,hash));
    return routeWrite;
  },async save(bytes,view) {
    await fs.mkdir(downloads,{recursive:true});
    const name='POD-'+view+'-'+randomUUID()+'.webp';
    await fs.writeFile(path.join(downloads,name),bytes,{flag:'wx'});
    return name;
  }}});
if(process.env.POD_DATA_DIR && path.basename(dataDir).startsWith('pod-nsh-smoke-')) {
  await fs.writeFile(path.join(dataDir,'runtime.json'),JSON.stringify({pid:process.pid,port:service.port}));
}
process.stdout.write('POD_READY '+JSON.stringify({origin:'http://127.0.0.1:'+service.port,session,resume})+'\n');
process.stdin.resume();
process.stdin.once('end',async()=>{
  await service.close();
  await fonts.cleanup();
  lock.close();
});
