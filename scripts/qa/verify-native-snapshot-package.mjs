import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractFile, listPackage } from '@electron/asar';
import { PHOTO_PRODUCT_KINDS } from '../../shared/product-kinds.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export async function verifyNativeSnapshotPackage(archive, outputDirectory) {
  archive = await realpath(path.resolve(archive));
  const entries = listPackage(archive).map(entry => entry.split(path.sep).join('/'));
  const files = ['dist/mockup-templates/v4/manifest.json', ...PHOTO_PRODUCT_KINDS.flatMap(kind => [
    `dist/mockup-templates/v4/${kind}.png`,
    ...['source', 'shadow', 'optical'].map(layer => `dist/mockup-templates/v4/layers/${kind}-${layer}.png`),
  ])];
  const assets = [];
  for (const file of files) {
    assert.ok(entries.includes(`/${file}`), `Missing archive entry: ${file}`);
    const original = await readFile(path.join(repo, 'public', file.slice('dist/'.length)));
    const packed = extractFile(archive, path.normalize(file));
    assert.equal(hash(packed), hash(original), `Packaged asset differs: ${file}`);
    assets.push({ file, sha256: hash(packed) });
  }
  assert.ok(!entries.some(file => /dist\/mockup-templates\/(?:v3\/|layers\/|[^/]+\.(?:png|svg)$)/.test(file)), 'Legacy template assets are bundled');
  assert.ok(!entries.some(file => /\.glb$/i.test(file)), 'Legacy GLB assets are bundled');
  for (const file of ['server/native-snapshot.mjs', 'src/lib/product-surfaces.mjs']) {
    assert.equal(hash(extractFile(archive, path.normalize(file))), hash(await readFile(path.join(repo, file))), `Stale runtime: ${file}`);
  }
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'pod-native-asar-'));
  try {
    // A real Electron process retains ASAR fs/module support. Plain Node cannot run this loader.
    const probe = path.join(temporary, 'probe.cjs');
    await writeFile(probe, `
      const {app}=require('electron');
      const assert=require('node:assert/strict');
      const fs=require('node:fs/promises');
      const path=require('node:path');
      const {pathToFileURL}=require('node:url');
      const {createHash}=require('node:crypto');
      app.whenReady().then(async()=>{try{
        const archive=process.env.POD_SNAPSHOT_ARCHIVE;
        const sharpPath=require.resolve(path.join(archive,'node_modules/sharp'));
        assert.ok(sharpPath.startsWith(archive+path.sep),'Sharp must resolve from the packaged archive');
        const sharp=require(sharpPath);
        const {renderNativeSnapshotView}=await import(pathToFileURL(path.join(archive,'server/native-snapshot.mjs')));
        const input=await sharp({create:{width:320,height:320,channels:4,background:'#ff00ff'}}).png().toBuffer();
        const results=[];
        for(const kind of ['tshirt','mug','tumbler','canvas','mousepad'])for(const view of ['front','back']){
          const image=await renderNativeSnapshotView({kind,color:'#172231',mockupBackgroundColor:'#23647b',exportWidth:320,exportHeight:320},view,input);
          const webp=await sharp(image).webp({quality:92}).toBuffer();
          const metadata=await sharp(webp).metadata();
          assert.equal(metadata.format,'webp');assert.equal(metadata.width,320);assert.equal(metadata.height,320);
          const decoded=await sharp(webp).ensureAlpha().raw().toBuffer();
          assert.ok(decoded.some((value,index)=>index%4!==3&&value!==decoded[index%4]),'Product must contain visible detail');
          if(process.env.POD_SNAPSHOT_OUTPUT)await fs.writeFile(path.join(process.env.POD_SNAPSHOT_OUTPUT,kind+'-'+view+'.webp'),webp);
          results.push({kind,view,bytes:webp.length,sha256:createHash('sha256').update(webp).digest('hex')});
        }
        // Re-run the same loader without public/dist. A missing asset must fail rather than leak the checkout's assets.
        const missing=path.join(process.env.POD_SNAPSHOT_TEMP,'missing');
        for(const file of ['server/native-snapshot.mjs','src/lib/product-surfaces.mjs','shared/product-kinds.mjs','shared/product-print-calibration.mjs','shared/print-layout.mjs']){
          await fs.mkdir(path.dirname(path.join(missing,file)),{recursive:true});
          await fs.writeFile(path.join(missing,file),await fs.readFile(path.join(archive,file)));
        }
        await fs.symlink(archive+'.unpacked/node_modules',path.join(missing,'node_modules'),process.platform==='win32'?'junction':'dir');
        const isolated=await import(pathToFileURL(path.join(missing,'server/native-snapshot.mjs')));
        await assert.rejects(isolated.renderNativeSnapshotView({kind:'tshirt',exportWidth:320,exportHeight:320},'front',input),/Missing native snapshot asset: \\/mockup-templates\\/v4\\/tshirt.png/);
        console.log(JSON.stringify({sharpPath,renders:results,missingAssetRejected:true}));app.exit(0);
      }catch(error){console.error(error);app.exit(1);}});
    `);
    const env = { ...process.env, POD_SNAPSHOT_ARCHIVE: archive, POD_SNAPSHOT_TEMP: temporary, POD_SNAPSHOT_OUTPUT: outputDirectory || '' };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(require('electron'), [probe], { env, timeout: 60000, maxBuffer: 1024 * 1024 });
    const runtime = JSON.parse(stdout.trim());
    assert.equal(runtime.renders.length, 10);
    const evidence = { archive, archiveSha256: hash(await readFile(archive)), assets, ...runtime, scope: 'Disposable desktop ASAR inventory and native WebP render; no installed UI, signing, Windows, or live Shopify acceptance.' };
    if (outputDirectory) await writeFile(path.join(outputDirectory, 'evidence.json'), JSON.stringify(evidence, null, 2));
    return evidence;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv[2], 'Usage: node scripts/qa/verify-native-snapshot-package.mjs <app.asar> [existing-output-directory]');
  const evidence = await verifyNativeSnapshotPackage(process.argv[2], process.argv[3]);
  console.log(JSON.stringify({ archiveSha256: evidence.archiveSha256, assets: evidence.assets.length, renders: evidence.renders.length, missingAssetRejected: evidence.missingAssetRejected }));
}
