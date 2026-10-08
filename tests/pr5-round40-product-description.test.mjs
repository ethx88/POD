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
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-product-description-'));let app=await startServer({dataDir});
 t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#2468ac'}}).png().toBuffer();
 const asset=await app.store.saveAsset({name:'art.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 const product=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:asset.url},{id:'product'});delete product.tags;
 const proof={id:'proof',productId:product.id,status:'approved',imageUrl:asset.url,templateRecipe:{version:2,templateRevision:'native-alpha-v4',view:'front',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,product:structuredClone(product)}};
 await app.store.upsert('mockups',proof);
 const nativeFetch=globalThis.fetch;
 return {get app(){return app;},product,bytes,asset,post:(route,body)=>nativeFetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),async restart(){await app.close();app=await startServer({dataDir});}};
}
test('actual product API rejects invalid plain descriptions before Ready or Draft writes and preserves valid nullable strings',async t=>{
 const f=await fixture(t);
 for(const description of [{},[],1,true,'x'.repeat(50001)]) for(const status of ['ready','draft']){const response=await f.post('/api/records/products',{...f.product,status,description});assert.equal(response.status,400,await response.clone().text());assert.equal(await f.app.store.get('products',f.product.id),null);}
 await f.app.store.upsert('productTypes', f.product.catalog.typeSnapshot);
  let saved;for(const description of [undefined,null,'','  ','<p>Legacy HTML</p>','x'.repeat(50000)]){const response=await f.post('/api/records/products',{...(saved||f.product),description});assert.equal(response.status,200,await response.clone().text());saved=await response.json();assert.equal(saved.description,description);}
 await f.restart();assert.deepEqual(await f.app.store.get('products',saved.id),saved);
});
test('historical malformed descriptions fail direct and API sync and reconcile before HTTP; explicit repair preserves recipe, backup and PNG',async t=>{
 const f=await fixture(t),owner={id:'shop',name:'Shop',domain:'fixture.myshopify.com'},mapping={id:'shop:product',storeId:'shop',productId:'product',remoteId:'gid://shopify/Product/1'};
 await f.app.store.upsert('stores',owner);await f.app.store.setSecret('store','shop','disposable-token');await f.app.store.upsert('remoteMaps',mapping);
 const history=await f.app.store.get('mockups','proof');const backup={id:'catalog-v1',products:[{...f.product,description:{raw:true}}],mockups:[history]};await f.app.store.upsert('catalogBackups',backup);
 const nativeFetch=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('Unexpected remote transport');};t.after(()=>{globalThis.fetch=nativeFetch;});
 for(const description of [{raw:true},[],1,'x'.repeat(50001)]) {
  const raw={...f.product,status:'ready',description};await f.app.store.upsert('products',raw);
  for(const operation of [syncShopifyProduct,reconcileShopifyProduct])await assert.rejects(operation(owner,raw,f.app.store),error=>error.status===400&&/description/i.test(error.message));
  for(const route of ['sync','reconcile']){const response=await f.post(`/api/stores/shop/${route}`,{productId:raw.id});assert.equal(response.status,400);assert.match((await response.json()).error,/description/i);}
  assert.equal(calls,0);assert.deepEqual(await f.app.store.get('products',raw.id),raw);assert.deepEqual(await f.app.store.get('remoteMaps',mapping.id),mapping);
 }
 await f.restart();const raw=await f.app.store.get('products',f.product.id);assert.equal(raw.description.length,50001);
 const rejected=await f.post('/api/records/products',{id:raw.id,revision:raw.revision,title:'Unrelated metadata'});assert.equal(rejected.status,400);assert.deepEqual(await f.app.store.get('products',raw.id),raw);
 const response=await f.post('/api/records/products',{id:raw.id,revision:raw.revision,description:'Repaired plain description'});assert.equal(response.status,200,await response.clone().text());const saved=await response.json();assert.equal(saved.description,'Repaired plain description');assert.deepEqual(saved.catalog,raw.catalog);await f.restart();assert.deepEqual(await f.app.store.get('products',raw.id),saved);
 assert.deepEqual(await f.app.store.get('mockups','proof'),history);assert.deepEqual(await f.app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path),f.bytes);
});
async function contentTab(){
 const source=await fs.readFile(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('editor.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=new Set(['ContentTab','productTagsInput','splitList']);const selected=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.has(node.name?.text)).map(node=>node.getText(ast)).join('\n');
 const code=ts.transpileModule(selected,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
 const React={createElement:(type,props,...children)=>({type,props:props||{},children})};
 const html=await import('../shared/html.mjs');const RichTextEditor=()=>null;
 return {render:new Function('React','sanitizeRichHtml','escapeToHtml','htmlToPlainText','RichTextEditor','ProductStoreSettings',code+';return ContentTab;')(React,html.sanitizeRichHtml,html.escapeToHtml,html.htmlToPlainText,RichTextEditor,()=>null),RichTextEditor};
}
function elements(node){return !node||typeof node!=='object'?[]:[node,...(node.children||[]).flatMap(elements)];}
test('actual ContentTab safely displays raw historical descriptions and only explicit rich-text callback repairs both fields',async()=>{
 const {render,RichTextEditor}=await contentTab();
 for(const description of [{raw:true},[],1,true,'x'.repeat(50001)]){
  const draft={title:'History',status:'draft',description},before=structuredClone(draft);let changed;
  const nodes=elements(render({draft,onChange:next=>changed=next}));const editor=nodes.find(node=>node.type===RichTextEditor);assert.ok(editor);assert.equal(editor.props.value,'');assert.ok(nodes.some(node=>node.props.role==='alert'));assert.deepEqual(draft,before);assert.equal(changed,undefined);
  editor.props.onChange('<p>Repaired</p>','Repaired');assert.equal(changed.description,'Repaired');assert.equal(changed.descriptionHtml,'<p>Repaired</p>');assert.deepEqual(draft,before);
 }
 for(const description of [undefined,null,'','<script>unsafe()</script>','Plain & text']){const nodes=elements(render({draft:{title:'Valid',status:'draft',description},onChange(){}}));assert.ok(!nodes.some(node=>node.props.role==='alert'));assert.ok(!nodes.find(node=>node.type===RichTextEditor).props.value.includes('<script>'));}
});
test('actual Shopify resolver preserves nullable, plain and legacy HTML semantics without coercion',async()=>{
 const source=await fs.readFile(new URL('../server/shopify.mjs',import.meta.url),'utf8'),ast=ts.createSourceFile('shopify.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const functions=new Set(['resolveDescriptionHtml','validateProductDescription']);const nodes=ast.statements.filter(node=>(ts.isFunctionDeclaration(node)&&functions.has(node.name?.text))||(ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>item.name.getText(ast)==='LEGACY_HTML_DESCRIPTION')));
 const code=nodes.map(node=>node.getText(ast).replace(/^export /,'')).join('\n');const html=await import('../shared/html.mjs');const resolve=Function('sanitizeRichHtml','escapeToHtml',code+';return resolveDescriptionHtml;')(html.sanitizeRichHtml,html.escapeToHtml);
 for(const description of [undefined,null,'','  ','Plain & text','<p>Legacy <strong>HTML</strong></p>','x'.repeat(50000)]){const product={description};const before=structuredClone(product);const expected=html.sanitizeRichHtml(typeof description==='string'&&/<\/?[a-z][a-z0-9]*\b[^>]*>/i.test(description)?description:html.escapeToHtml(description??''));assert.equal(resolve(undefined,product),expected);assert.deepEqual(product,before);}
 assert.equal(resolve({description:'Store plain'}, {description:'Product plain'}),html.escapeToHtml('Store plain'));
 assert.equal(resolve(undefined,{description:'Unused plain',descriptionHtml:'<p>Rich</p><script>bad()</script>'}),'<p>Rich</p>');
 for(const description of [{},[],1,true,'x'.repeat(50001)]){assert.throws(()=>resolve(undefined,{description}),error=>error.status===400);assert.throws(()=>resolve({description},{description:'Valid'}),error=>error.status===400);}
});
