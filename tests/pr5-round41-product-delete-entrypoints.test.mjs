import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import initSqlJs from 'sql.js';
import ts from 'typescript';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct,createProductType} from '../shared/catalog.mjs';
const require=createRequire(import.meta.url);
async function fixture(t,fail){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-delete-entry-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:2,height:2,channels:4,background:'#2468ac'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'history.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Original',imageUrl:asset.url},{id:'product'}),proof={id:'proof',productId:product.id,title:'Saved proof',status:'approved',createdAt:'2026-10-08T00:00:00.000Z',imageUrl:asset.url},foreign={...proof,id:'foreign-proof',productId:'other'},history={id:'history',productId:product.id,previewAssetId:asset.id};
 for(const [collection,record]of [['products',product],['mockups',proof],['mockups',foreign],['customizations',history],['catalogBackups',history],['remoteMaps',{id:'shop:product',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/1'}]])await app.store.upsert(collection,record);
 if(fail){await app.close();const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')}),file=path.join(dir,'pod-studio.sqlite'),db=new SQL.Database(await fs.readFile(file));db.run("CREATE TRIGGER block_product_delete BEFORE DELETE ON records WHEN OLD.collection = 'products' BEGIN SELECT RAISE(ABORT, 'fixture parent failure'); END");await fs.writeFile(file,Buffer.from(db.export()));db.close();app=await startServer({dataDir:dir});}
 return {get app(){return app;},product,proof,foreign,history,asset,bytes,async restart(){await app.close();app=await startServer({dataDir:dir});}};
}
async function actualCallback(entrypoint,bindings){
 const source=await fs.readFile(new URL(entrypoint==='Home'?'../src/pages/Home.tsx':'../src/App.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile(entrypoint,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let body;
 function visit(node){if(entrypoint==='Home'&&ts.isFunctionDeclaration(node)&&node.name?.text==='remove')body=node.getText(ast);if(entrypoint==='App'&&ts.isJsxAttribute(node)&&node.name.getText(ast)==='onDelete'&&node.initializer&&ts.isJsxExpression(node.initializer))body=node.initializer.expression.getText(ast);ts.forEachChild(node,visit);}visit(ast);assert.ok(body);
 const code=ts.transpileModule(entrypoint==='Home'?body+'\nconst callback = remove;':'const callback = '+body+';',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function(...Object.keys(bindings),code+';return callback;')(...Object.values(bindings));
}
for(const entrypoint of ['Home','App'])for(const fail of [true,false])test(`actual ${entrypoint} delete ${fail?'failure preserves saved proof and editor':'success uses atomic parent cascade'} through API and SQLite restart`,async t=>{
 const f=await fixture(t,fail),calls=[],notifications=[];let confirmation,editing=f.product,refreshes=0;
 const refresh=async()=>refreshes++,notify=(...args)=>notifications.push(args),setConfirmRequest=request=>confirmation=request;
 const deleteRecord=async(collection,id)=>{calls.push([collection,id]);const response=await fetch(`http://127.0.0.1:${f.app.port}/api/records/${collection}/${id}`,{method:'DELETE'});if(!response.ok)throw Error((await response.json()).error);};
 const bindings={studio:{ask:setConfirmRequest,refresh,notify},state:{mockups:[f.proof,f.foreign]},deleteRecord,refresh,notify,setConfirmRequest,setEditing:value=>editing=value};
 const callback=await actualCallback(entrypoint,bindings);callback(f.product);assert.equal(calls.length,0);await confirmation.onConfirm();
 if(fail)assert.deepEqual(await f.app.store.get('mockups','proof'),f.proof,'parent failure must retain the saved proof');
 assert.deepEqual(calls,[['products','product']]);assert.equal(refreshes,fail?0:1);assert.equal(notifications.at(-1)[1]?.error,fail?true:undefined);if(entrypoint==='App')assert.deepEqual(editing,fail?f.product:null);
 async function readback(){assert.deepEqual(await f.app.store.get('products','product'),fail?f.product:null);assert.deepEqual(await f.app.store.get('mockups','proof'),fail?f.proof:null);assert.deepEqual(await f.app.store.get('mockups','foreign-proof'),f.foreign);assert.deepEqual(await f.app.store.get('customizations','history'),f.history);assert.deepEqual(await f.app.store.get('catalogBackups','history'),f.history);assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path),f.bytes);assert.equal(Boolean(await f.app.store.get('remoteMaps','shop:product')),fail);}
 await readback();await f.restart();await readback();
});
