import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import React from 'react';
import {renderToString} from 'react-dom/server';
import {createServer} from 'vite';
import ts from 'typescript';
import sharp from 'sharp';
import {createCatalogProduct,createProductType} from '../shared/catalog.mjs';
import {escapeToHtml,htmlToPlainText} from '../shared/html.mjs';
import {startServer} from '../server/index.mjs';
const stores=[{id:'shop',name:'Shop',domain:'shop.myshopify.com'},{id:'other',name:'Other',domain:'other.myshopify.com'}];
function product(){return createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id:'product'});}
async function callbacks(p,storeId='shop'){
 const raw=await fs.readFile(new URL('../src/editor/ProductStoreSettings.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('ProductStoreSettings.tsx',raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const body=ast.statements.filter(n=>!ts.isImportDeclaration(n)).map(n=>n.getText(ast).replace(/^export /,'')).join('\n');const compiled=ts.transpileModule(body,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
 const changes=[],bindings={React,useStudio:()=>({state:{stores}}),useState:()=>[storeId,()=>{}],useMemo:fn=>fn(),useEffect(){},StoreIcon:()=>null,CircleAlert:()=>null,RichTextEditor:props=>React.createElement('textarea',{value:props.value,readOnly:true}),escapeToHtml,htmlToPlainText};
 const Component=Function(...Object.keys(bindings),compiled+';return ProductStoreSettings;')(...Object.values(bindings));const tree=Component({product:p,onChange:next=>changes.push(next)});
 const nodes=[];function visit(n){if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(visit);return;}nodes.push(n);visit(n.props?.children);}visit(tree);return {tree,nodes,changes};
}
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round46-store-settings-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});for(const s of stores)await app.store.upsert('stores',s);return {get app(){return app;},async restart(){await app.close();app=await startServer({dataDir:dir});},async request(p){return fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(p)});}};}
test('whole React store settings shows repair notice for historical missing price maps without any write',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round46-ssr-'));const vite=await createServer({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,cacheDir:path.join(dir,'cache'),logLevel:'silent',server:{watch:null}});t.after(async()=>{await vite.close();await fs.rm(dir,{recursive:true,force:true});});await vite.listen();await vite.environments.ssr.pluginContainer.buildStart({});
 const {ProductStoreSettings}=await vite.ssrLoadModule('/src/editor/ProductStoreSettings.tsx');const {StudioContext}=await vite.ssrLoadModule('/src/studio.tsx');
 for(const override of [{},{currency:'EUR'},{currency:25,prices:{}},{currency:'USD',prices:null},{currency:'USD',prices:[]}]){const p=product();p.storeOverrides={shop:override};const original=structuredClone(p),writes=[];const html=renderToString(React.createElement(StudioContext.Provider,{value:{state:{stores},notify(){}}},React.createElement(ProductStoreSettings,{product:p,onChange:next=>writes.push(next)})));assert.match(html,/role="alert"/);assert.match(html,/cần sửa/i);assert.deepEqual(p,original);assert.deepEqual(writes,[]);}
});
test('explicit selected-store removal and recreate repair raw historical overrides while strict API and assets remain intact',async t=>{
 const f=await fixture(t),p=product();p.storeOverrides={shop:{},other:{currency:'USD',prices:{},title:'Other title'}};const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#cb1c3b'}}).png().toBuffer(),asset=await f.app.store.saveAsset({name:'history.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});p.artworkUrl=asset.url;p.catalog.layouts[0].artworkUrl=asset.url;
 const backup={id:'backup',product:structuredClone(p)},history={id:'history',productId:p.id,title:'Historical PNG',imageUrl:asset.url,createdAt:'2020-01-01T00:00:00Z',status:'draft'};await f.app.store.upsert('products',p);await f.app.store.upsert('mockups',history);await f.app.store.upsert('catalogBackups',backup);
 const bad=await f.request(p);assert.equal(bad.status,400);assert.deepEqual(await f.app.store.get('products',p.id),p);
 await f.restart();assert.deepEqual(await f.app.store.get('products',p.id),p);assert.deepEqual(await f.app.store.get('catalogBackups','backup'),backup);const ui=await callbacks(await f.app.store.get('products',p.id));assert.equal(ui.changes.length,0);const toggle=ui.nodes.find(n=>n.type==='input'&&n.props.type==='checkbox');toggle.props.onChange({target:{checked:false}});const removed=ui.changes[0];assert.deepEqual(removed.storeOverrides,{other:p.storeOverrides.other});assert.deepEqual(p.storeOverrides.shop,{});const repaired=await f.request(removed);assert.equal(repaired.status,200);const saved=await repaired.json();
 const normal=await callbacks(saved);normal.nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});assert.deepEqual(normal.changes[0].storeOverrides.shop,{currency:'USD',prices:{}});const response=await f.request(normal.changes[0]);assert.equal(response.status,200);
 await f.restart();assert.deepEqual(await f.app.store.get('catalogBackups','backup'),backup);assert.deepEqual(await f.app.store.get('mockups','history'),history);assert.deepEqual(await fs.readFile(asset.path),bytes);assert.deepEqual((await f.app.store.get('products',p.id)).storeOverrides.other,p.storeOverrides.other);
});
test('valid authored override callbacks preserve title description manual zero and nullable display without automatic rewrite',async()=>{
 const p=product(),id=p.catalog.variants[0].id;p.storeOverrides={shop:{currency:'USD',prices:{[id]:0},title:'Manual title',description:'Manual description',descriptionHtml:'<p>Manual description</p>'}};const original=structuredClone(p),ui=await callbacks(p);assert.equal(ui.changes.length,0);assert.equal(ui.nodes.find(n=>n.type==='input'&&n.props.type==='number').props.value,0);assert.deepEqual(p,original);
 ui.nodes.find(n=>n.type==='input'&&n.props.type==='number').props.onChange({target:{value:'12.50'}});assert.equal(ui.changes[0].storeOverrides.shop.prices[id],12.5);assert.equal(ui.changes[0].storeOverrides.shop.title,'Manual title');assert.equal(ui.changes[0].storeOverrides.shop.descriptionHtml,'<p>Manual description</p>');
 const nullable=structuredClone(p);nullable.storeOverrides.shop.prices[id]=null;const nullUI=await callbacks(nullable);assert.equal(nullUI.nodes.find(n=>n.type==='input'&&n.props.type==='number').props.value,'');assert.equal(nullable.storeOverrides.shop.prices[id],null);assert.equal(nullUI.changes.length,0);
 const other=await callbacks({...p,storeOverrides:{...p.storeOverrides,other:{}}},'shop');assert.equal(other.nodes.some(n=>n.props?.role==='alert'),false);assert.deepEqual(other.changes,[]);
});

test('editing a valid selected override never filters another malformed store and strict Save still rejects it',async t=>{
 const f=await fixture(t),p=product(),id=p.catalog.variants[0].id;p.storeOverrides={shop:{currency:'USD',prices:{[id]:0}},other:{}};await f.app.store.upsert('products',p);const ui=await callbacks(p);ui.nodes.find(n=>n.type==='input'&&n.props.type==='number').props.onChange({target:{value:'15'}});const next=ui.changes[0];assert.deepEqual(next.storeOverrides.other,{});assert.equal(next.storeOverrides.shop.prices[id],15);const response=await f.request(next);assert.equal(response.status,400);assert.deepEqual(await f.app.store.get('products',p.id),p);
 const nullable=structuredClone(p);nullable.storeOverrides.shop.prices[id]=null;const nullResponse=await f.request(nullable);assert.equal(nullResponse.status,400);assert.deepEqual(await f.app.store.get('products',p.id),p);
});

test('actual currency delete and retype stays editable while partial and empty codes still fail strict Save',async t=>{
 const f=await fixture(t);let p=product();p.storeOverrides={shop:{currency:'USD',prices:{}}};await f.app.store.upsert('products',p);const original=structuredClone(p);
 for(const value of ['US','U','','E','EU','EUR']){
  const ui=await callbacks(p);assert.equal(ui.nodes.some(n=>n.props?.role==='alert'),false,'editable string does not become an unsafe shape');const currency=ui.nodes.find(n=>n.type==='input'&&n.props['aria-label']==='Mã tiền tệ cửa hàng');assert.ok(currency,'currency input stays mounted after each edit');currency.props.onChange({target:{value}});p=ui.changes[0];assert.equal(p.storeOverrides.shop.currency,value);
  if(value!=='EUR'){const response=await f.request(p);assert.equal(response.status,400);assert.deepEqual(await f.app.store.get('products',p.id),original);}
 }
 const finalUI=await callbacks(p);assert.ok(finalUI.nodes.find(n=>n.type==='input'&&n.props['aria-label']==='Mã tiền tệ cửa hàng'));assert.equal(finalUI.nodes.some(n=>n.props?.role==='alert'),false);
 // Foreign currency retains the existing requirement for every enabled variant price.
 assert.equal((await f.request(p)).status,400);for(const variant of p.catalog.variants.filter(v=>v.enabled))p.storeOverrides.shop.prices[variant.id]=12;
 const saved=await f.request(p);assert.equal(saved.status,200);assert.equal((await saved.json()).storeOverrides.shop.currency,'EUR');assert.deepEqual(original.storeOverrides,{shop:{currency:'USD',prices:{}}});
});
