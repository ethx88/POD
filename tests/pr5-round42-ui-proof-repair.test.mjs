import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import React from 'react';
import {renderToString} from 'react-dom/server';
import {createServer} from 'vite';
import * as catalog from '../shared/catalog.mjs';
import * as readiness from '../shared/mockup-readiness.mjs';
import * as layout from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';
const root=new URL('../',import.meta.url);
async function astFor(file){const source=await fs.readFile(new URL(file,root),'utf8');return ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);}
function action(ast,name,bindings){let node;function visit(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name)node=n;ts.forEachChild(n,visit);}visit(ast);assert.ok(node,name);const code=ts.transpileModule(node.getText(ast).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(bindings),code+';return '+name+';')(...Object.values(bindings));}
function nodes(n){return !n||typeof n!=='object'?[]:[n,...(n.children||[]).flat(Infinity).flatMap(nodes)];}
function text(n){return n==null?'':typeof n==='object'?(n.children||[]).flat(Infinity).map(text).join(''):String(n);}
function p(id='product'){return catalog.createCatalogProduct(catalog.createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id});}
async function render(file,name,state,view='grid',hash=''){
 const ast=await astFor(file),names=[...new Set(ast.statements.filter(ts.isImportDeclaration).flatMap(n=>n.importClause?.namedBindings&&ts.isNamedImports(n.importClause.namedBindings)?n.importClause.namedBindings.elements.map(x=>x.name.text):[]))];let hook=0;
 const bindings=Object.fromEntries(names.map(n=>[n,n])),calls=[],notices=[];
 Object.assign(bindings,catalog,readiness,layout,{lifestyleSurface:action(await astFor('src/lib/lifestyle-catalog.ts'),'lifestyleSurface',{...catalog,...readiness,...layout}),React:{Fragment:'Fragment',createElement:(type,props,...children)=>({type,props:props||{},children})},window:{location:{hash},scrollTo(){}},useStudio:()=>({state,search:'',view,setView(){},notify:(...v)=>notices.push(v),refresh:async()=>{},goto(){}}),useState:initial=>{const n=hook++;return [name==='CustomizePage'&&n===0?state.products[0].id:typeof initial==='function'?initial():initial,()=>{}];},useRef:value=>({current:value}),useEffect(){},useMemo:fn=>fn(),byNewest:rows=>rows,matches:()=>true,validateQuad:()=>'',api:async(...v)=>{calls.push(v);return {};},dateLabel:x=>x,dateTimeLabel:x=>x});
 const body=ast.statements.filter(n=>!ts.isImportDeclaration(n)).map(n=>n.getText(ast).replace(/^export /,'')).join('\n');const code=ts.transpileModule(body,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
 const component=Function(...Object.keys(bindings),code+';return '+name+';')(...Object.values(bindings));return {tree:component(name==='SyncDraftModal'?{store:state.stores[0],onClose(){}}:undefined),calls,notices};
}
async function fixture(t,status='ready'){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round42-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:10,height:10,channels:4,background:'#cf2636'}}).webp().toBuffer(),asset=await app.store.saveAsset({name:'proof.webp',dataUrl:'data:image/webp;base64,'+bytes.toString('base64')});
 const product=p();product.artworkUrl=asset.url;product.catalog.layouts[0].artworkUrl=asset.url;product.status=status;product.mockupIds=['proof'];
 const proof={id:'proof',title:'Proof',productId:product.id,imageUrl:asset.url,status:'approved',createdAt:'2026-01-01T00:00:00Z',templateRecipe:{version:2,templateRevision:'native-alpha-v4',projection:catalog.MOCKUP_PROJECTION,compositor:catalog.MOCKUP_COMPOSITOR,view:'front',product:structuredClone(product)}};
 await app.store.upsert('products',product);await app.store.upsert('mockups',proof);
 const api=async(route,body)=>{const r=await fetch(`http://127.0.0.1:${app.port}`+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw Error(j.error);return j;};
 return {get app(){return app;},product,proof,asset,bytes,api,async state(){return api('/api/state');},async restart(){await app.close();app=await startServer({dataDir:dir});},async remove(beforeReadySave){let undo;const notices=[],state=await api('/api/state'),ast=await astFor('src/pages/Mockups.tsx');await action(ast,'removeMockup',{state,products:state.products,api,hasCatalogSnapshot:catalog.hasCatalogSnapshot,countCurrentApprovedMockups:readiness.countCurrentApprovedMockups,setBusy(){},deleteRecord:async(c,id)=>{const r=await fetch(`http://127.0.0.1:${app.port}/api/records/${c}/${id}`,{method:'DELETE'});assert.equal(r.status,200);},saveRecord:async(c,v)=>{if(c==='products'&&beforeReadySave)await beforeReadySave(v);return api('/api/records/'+c,v);},fetch:(url,options)=>fetch(`http://127.0.0.1:${app.port}`+url,options),studio:{refresh:async()=>{},notify:(m,o)=>{notices.push([m,o]);if(o?.undo)undo=o.undo;}}})(proof);return {undo,notices};}};
}

test('all store eligibility surfaces use actual current-byte approval hints and fail stale or missing assets',async t=>{
 const f=await fixture(t);await f.app.store.upsert('stores',{id:'shop',name:'Shop',domain:'fixture.myshopify.com'});
 for(const state of [await f.state(),{...(await f.state()),mockupApprovals:[]}])for(const view of ['grid','table']){
  const current=state.mockupApprovals.some(a=>a.mockupIds.length);const h=await render('src/pages/Connections.tsx','StoresPage',state,view),all=nodes(h.tree),sync=all.find(n=>view==='grid'?n.type==='button'&&text(n)==='Đồng bộ':n.type==='IconButton'&&n.props.label==='Đồng bộ');assert.ok(sync);assert.equal(sync.props.disabled,!current);
  const modal=await render('src/pages/Connections.tsx','SyncDraftModal',state,view,'#stores?product=product');await nodes(modal.tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});assert.equal(modal.calls.length,current?1:0);
 }
 await fs.unlink(f.asset.path);const state=await f.state();assert.deepEqual(state.mockupApprovals[0].mockupIds,[]);const h=await render('src/pages/Connections.tsx','SyncDraftModal',state,'grid','#stores?product=product');await nodes(h.tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});assert.deepEqual(h.calls,[]);
});
test('actual picker renders malformed historical catalogs with repair notices and preserves raw/history through restart',async t=>{
 const f=await fixture(t);for(const bad of [{},true,'old',[],{version:1,layouts:[]},{typeSnapshot:{surfaces:{}}}]){
  const raw={...f.product,catalog:bad};await f.app.store.upsert('products',raw);const state=await f.state();
  for(const [file,name] of [['src/pages/Customize.tsx','CustomizePage'],['src/pages/Mockups.tsx','MockupsPage']]){const h=await render(file,name,state,'grid','#mockups?product=product');assert.ok(nodes(h.tree).some(n=>n.props.role==='alert'&&/catalog/i.test(text(n))),name);assert.deepEqual(h.calls,[]);assert.deepEqual(await f.app.store.get('products',raw.id),raw);}
 }
 const raw=await f.app.store.get('products',f.product.id);await f.restart();assert.deepEqual(await f.app.store.get('products',raw.id),raw);assert.deepEqual(await f.app.store.get('mockups',f.proof.id),f.proof);assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
for(const status of ['ready','synced'])test(`Undo restores genuine current proof and ${status} only to Ready, retaining frozen bytes`,async t=>{
 const f=await fixture(t,status),{undo,notices}=await f.remove();assert.ok(undo);assert.equal((await f.app.store.get('products',f.product.id)).status,'draft');await undo();const restored=await f.app.store.get('products',f.product.id);assert.equal(restored.status,'ready',JSON.stringify(notices));assert.deepEqual(await f.app.store.get('mockups',f.proof.id),f.proof);await f.restart();assert.equal((await f.app.store.get('products',restored.id)).status,'ready');assert.deepEqual(await fs.readFile(f.asset.path),f.bytes);
});
for(const change of ['content','status','delete-product','replace-proof','missing-bytes','failed-restore'])test(`Undo preserves intervening ${change} and does not resurrect readiness`,async t=>{
 const f=await fixture(t),{undo}=await f.remove();let expected;
 if(change==='status')await f.api('/api/records/mockups',{...f.proof,id:'other-proof'});
 if(change==='content'||change==='status'){const current=await f.app.store.get('products',f.product.id);expected=await f.api('/api/records/products',{...current,...(change==='content'?{title:'Changed'}:{status:'ready',mockupIds:['other-proof']})});}
 if(change==='delete-product')await f.app.store.delete('products',f.product.id);
 if(change==='replace-proof'){expected={...f.proof,title:'Replacement',status:'draft'};await f.api('/api/records/mockups',expected);}
 if(change==='missing-bytes')await fs.unlink(f.asset.path);
 if(change==='failed-restore')f.app.store.commitMockupMutation=async()=>{throw Error('Injected restore persistence failure');};
 await undo();if(change==='replace-proof')assert.deepEqual(await f.app.store.get('mockups',f.proof.id),expected);else if(change==='delete-product')assert.equal(await f.app.store.get('products',f.product.id),null);else assert.equal((await f.app.store.get('products',f.product.id)).status,change==='status'?'ready':'draft');if(change==='status')assert.deepEqual(await f.app.store.get('products',f.product.id),expected);if(change==='failed-restore')assert.equal(await f.app.store.get('mockups',f.proof.id),null);if(change==='content')assert.equal((await f.app.store.get('products',f.product.id)).title,'Changed');
});
test('create-only mockup restore rejects existing replacement and CAS-fences a held concurrent create',async t=>{
 const f=await fixture(t);const url=`http://127.0.0.1:${f.app.port}/api/records/mockups`,options={method:'POST',headers:{'content-type':'application/json','if-none-match':'*'},body:JSON.stringify(f.proof)};assert.equal((await fetch(url,options)).status,412);
 await f.app.store.delete('mockups',f.proof.id);let release,read;const held=new Promise(r=>release=r),observed=new Promise(r=>read=r),original=f.app.store.get;let wait=true;
 f.app.store.get=async(c,id)=>{const value=await original(c,id);if(wait&&c==='mockups'&&id===f.proof.id){wait=false;read();await held;}return value;};
 const response=fetch(url,options);await observed;const winner={...f.proof,title:'Concurrent replacement'};await f.app.store.upsert('mockups',winner);release();const result=await response;assert.equal(result.status,409);assert.deepEqual(await original('mockups',f.proof.id),winner);f.app.store.get=original;
});


test('Undo product revision CAS preserves an edit racing after fresh proof check',async t=>{
 const f=await fixture(t);let winner;const {undo}=await f.remove(async current=>{winner=await f.api('/api/records/products',{...current,status:'draft',title:'Racing edit'});});
 await undo();assert.deepEqual(await f.app.store.get('products',f.product.id),winner);assert.equal(winner.status,'draft');assert.deepEqual(await f.app.store.get('mockups',f.proof.id),f.proof);
});


test('whole React Mockups SSR rejects the actual malformed surface-object picker case',async t=>{
 const f=await fixture(t);const raw={...f.product,catalog:{typeSnapshot:{surfaces:{}}}};await f.app.store.upsert('products',raw);const state=await f.state();
 const vite=await createServer({configFile:false,logLevel:'silent',server:{watch:null}});t.after(()=>vite.close());await vite.listen();await vite.environments.ssr.pluginContainer.buildStart({});
 const {MockupsPage}=await vite.ssrLoadModule('/src/pages/Mockups.tsx'),{StudioContext}=await vite.ssrLoadModule('/src/studio.tsx');const originalWindow=globalThis.window;globalThis.window={location:{hash:'#mockups?product=product'}};
 try{const html=renderToString(React.createElement(StudioContext.Provider,{value:{state,view:'grid',search:'',notify(){},setView(){},refresh:async()=>{}}},React.createElement(MockupsPage)));assert.match(html,/role="alert"/);assert.match(html,/Catalog đã lưu không hợp lệ/);assert.deepEqual(await f.app.store.get('products',raw.id),raw);}finally{if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;}
});
