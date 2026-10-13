import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct,createProductType,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {syncShopifyProduct,reconcileShopifyProduct} from '../server/shopify.mjs';

async function fixture(t){
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-product-tags-'));let app=await startServer({dataDir});
 t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#2468ac'}}).png().toBuffer();
 const asset=await app.store.saveAsset({name:'art.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});delete product.tags;
 const proof={id:'proof',productId:product.id,status:'approved',imageUrl:asset.url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}};
 await app.store.upsert('mockups',proof);
 const nativeFetch=globalThis.fetch;
 return {get app(){return app;},product,bytes,asset,post:(route,body)=>nativeFetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),async restart(){await app.close();app=await startServer({dataDir});}};
}
test('Ready product rejects malformed tags before persistence despite genuine current proof',async t=>{
 const f=await fixture(t);
 for(const tags of ['summer',{summer:true},null]){const response=await f.post('/api/records/products',{...f.product,status:'ready',tags});assert.equal(response.status,400);assert.match((await response.json()).error,/tag/i);assert.equal(await f.app.store.get('products',f.product.id),null);}
});
test('product tags bounds, absence and explicit repair survive SQLite restart without invalid writes',async t=>{
 const f=await fixture(t);
 for(const tags of [1,[''],[' '],[{}],[null],Array(101).fill('tag'),['x'.repeat(241)]]){assert.equal((await f.post('/api/records/products',{...f.product,tags})).status,400);assert.equal(await f.app.store.get('products',f.product.id),null);}
 await f.app.store.upsert('productTypes', f.product.catalog.typeSnapshot);
  let response=await f.post('/api/records/products',f.product);assert.equal(response.status,200);let saved=await response.json();assert.equal(Object.hasOwn(saved,'tags'),false);
 for(const tags of [[],Array(100).fill('tag'),['x'.repeat(240)],[' spaced ']]){response=await f.post('/api/records/products',{...saved,tags});assert.equal(response.status,200);saved=await response.json();assert.deepEqual(saved.tags,tags);}
 for(const tags of ['bad',[false]]){assert.equal((await f.post('/api/records/products',{id:saved.id,revision:saved.revision,tags})).status,400);assert.deepEqual(await f.app.store.get('products',saved.id),saved);}
 await f.restart();assert.deepEqual(await f.app.store.get('products',saved.id),saved);assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path),f.bytes);
});
test('historical malformed tags fail sync and reconcile before HTTP and preserve raw records, mapping and PNG',async t=>{
 const f=await fixture(t),owner={id:'shop',name:'Shop',domain:'fixture.myshopify.com'},mapping={id:'shop:product',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/1'};
 await f.app.store.upsert('stores',owner);await f.app.store.setSecret('store','shop','disposable-token');await f.app.store.upsert('remoteMaps',mapping);
 const originalFetch=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Unexpected remote transport');};t.after(()=>{globalThis.fetch=originalFetch;});
 for(const tags of ['legacy',{raw:true},[{}]]){
  const raw={...f.product,status:'ready',tags};await f.app.store.upsert('products',raw);
  for(const route of ['sync','reconcile']){const response=await f.post(`/api/stores/shop/${route}`,{productId:raw.id});assert.equal(response.status,400);assert.match((await response.json()).error,/tag/i);}
  for(const operation of [syncShopifyProduct,reconcileShopifyProduct])await assert.rejects(operation(owner,raw,f.app.store),error=>error.status===400&&/tag/i.test(error.message));
  assert.equal(calls,0);assert.deepEqual(await f.app.store.get('products',raw.id),raw);assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);
 }
 await f.restart();const historical=await f.app.store.get('products',f.product.id);assert.deepEqual(historical.tags,[{}]);assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path),f.bytes);
 assert.equal((await f.post('/api/records/products',{id:historical.id,revision:historical.revision,description:'Unrelated edit'})).status,400);assert.deepEqual(await f.app.store.get('products',historical.id),historical);
 const repair=await f.post('/api/records/products',{id:historical.id,revision:historical.revision,tags:['repaired']});assert.equal(repair.status,200);const repaired=await repair.json();assert.deepEqual(repaired.tags,['repaired']);assert.deepEqual(repaired.catalog,historical.catalog);await f.restart();assert.deepEqual(await f.app.store.get('products',historical.id),repaired);
});

async function contentTab(){
 const source=await fs.readFile(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('editor.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=new Set(['ContentTab','productTagsInput','splitList']);const selected=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.has(node.name?.text)).map(node=>node.getText(ast)).join('\n');
 const code=ts.transpileModule(selected,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
 const React={createElement:(type,props,...children)=>({type,props:props||{},children})};
 return new Function('React','sanitizeRichHtml','escapeToHtml','htmlToPlainText','RichTextEditor','ProductStoreSettings',code+';return ContentTab;')(React,x=>x,x=>x,x=>x,()=>null,()=>null);
}
function elements(node){return !node||typeof node!=='object'?[]:[node,...(node.children||[]).flatMap(elements)];}
test('actual ContentTab safely displays historical tags and repairs only through explicit input callback',async()=>{
 const render=await contentTab();
 for(const tags of ['legacy',{raw:true},['valid',{},'',false,'x'.repeat(241)],Array(101).fill('valid')]){
  const draft={title:'Historical',description:'',status:'draft',tags},before=structuredClone(draft);let changed;
  const tree=render({draft,onChange:next=>changed=next}),nodes=elements(tree),input=nodes.find(node=>node.type==='input'&&node.props.placeholder==='summer, minimal');
  assert.ok(input);assert.ok(nodes.some(node=>node.props.role==='alert'));assert.ok(input.props.value.length<=100*242);assert.ok(!input.props.value.includes('[object Object]'));if(Array.isArray(tags)&&tags.length<100)assert.equal(input.props.value,'valid');assert.deepEqual(draft,before);assert.equal(changed,undefined);
  input.props.onChange({target:{value:'summer, minimal'}});assert.deepEqual(changed.tags,['summer','minimal']);assert.deepEqual(draft,before);
 }
 for(const tags of [undefined,[],['valid'],Array(100).fill('valid'),['x'.repeat(240)]]){const nodes=elements(render({draft:{title:'Valid',description:'',status:'draft',tags},onChange:()=>{}}));assert.ok(!nodes.some(node=>node.props.role==='alert'));}
});
