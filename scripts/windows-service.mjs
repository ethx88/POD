import {execFileSync} from 'node:child_process';
import {cpSync,copyFileSync,mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const runtime=path.resolve('release/nsh/POD Studio');
export const runner=path.join(runtime,'POD Studio.exe');
export const service=path.join(runtime,'nsh/assets/service');
export function prepare() {
  const lock=readFileSync('package-lock.json');
  const hash=createHash('sha256').update(lock).update(process.version).digest('hex');
  const deps=path.resolve('release/services',hash);
  if(!existsSync(path.join(deps,'ready'))) {
    mkdirSync(deps,{recursive:true});
    for(const file of ['package.json','package-lock.json']) copyFileSync(file,path.join(deps,file));
    execFileSync(process.execPath,[process.env.npm_execpath,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:deps,stdio:'inherit'});
    if(existsSync(path.join(deps,'node_modules/electron'))) throw Error('Unexpected Electron runtime');
    writeFileSync(path.join(deps,'ready'),hash);
  }
  return deps;
}

export function assemble(deps) {
  if(!existsSync(runner)) throw Error('Missing packaged NSH runtime');
  mkdirSync(service,{recursive:true});
  copyFileSync(process.execPath,path.join(service,'node.exe'));
  writeFileSync(path.join(service,'package.json'),JSON.stringify({private:true,type:'module'}));
  // The prepared tree is immutable for a given lockfile and Node version.
  const marker=path.join(service,'dependency-version');
  if (!existsSync(marker) || readFileSync(marker,'utf8')!==path.basename(deps)) {
    cpSync(path.join(deps,'node_modules'),path.join(service,'node_modules'),{recursive:true});
    writeFileSync(marker,path.basename(deps));
  }
  for(const dir of ['desktop','server','shared','assets/storefront-fonts','public/samples','public/storefront','src/lib/product-surfaces.mjs','dist']) {
    cpSync(dir,path.join(service,dir),{recursive:true,filter:src=>!/^dist\/(models|mockup-templates\/(layers|v3))(\/|$)/.test(src.replaceAll('\\','/')) && !src.endsWith('.map')});
  }
  if(existsSync(path.join(service,'node_modules/electron'))) throw Error('Unexpected Electron runtime');
}

export function archive() {
  const out=path.resolve('release/POD-Studio-NSH-Windows-x64.zip');
  execFileSync('tar.exe',['-a','-cf',out,'-C',runtime,'.'],{stdio:'inherit'});
  console.log(out);
}
