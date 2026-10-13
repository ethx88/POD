import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import sharp from 'sharp';
import {createStorage} from '../server/storage.mjs';
import {startServer} from '../server/index.mjs';
const raw=await fs.readFile(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('editor.tsx',raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const names=new Set(['LegacyVariants','legacySizesInput','splitList']);const body=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.has(n.name?.text)).map(n=>n.getText(ast)).join('\n');const code=ts.transpileModule(body,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
const LegacyVariants=Function('React','NumberField',code+';return LegacyVariants;')(React,()=>null);
function elements(n){return !n||typeof n!=='object'?[]:[n,...React.Children.toArray(n.props?.children).flatMap(elements)];}
const at='2026-10-08T00:00:00Z';
function legacy(sizes){return {id:'legacy-product',kind:'mug',title:'Historical mug',color:'#ffffff',price:19,sizes,artworkUrl:'',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0},exportWidth:1800,exportHeight:2400,status:'draft',createdAt:at};}
test('actual legacy variants component safely displays malformed historical sizes with repair notice and only changes sizes on explicit input',()=>{
 for(const sizes of ['XL',{name:'XL'},42,true,['S',42],[''],['  ']]){
  const p=legacy(sizes),before=structuredClone(p),changes=[];const tree=LegacyVariants({draft:p,onChange:next=>changes.push(next)}),nodes=elements(tree),input=nodes.find(n=>n.type==='input'&&n.props.placeholder==='S, M, L, XL');
  assert.ok(input);assert.equal(typeof input.props.value,'string');assert.ok(!input.props.value.includes('[object Object]'));assert.ok(nodes.some(n=>n.props.role==='alert'));assert.match(renderToStaticMarkup(tree),/cần sửa/i);assert.deepEqual(p,before);assert.deepEqual(changes,[]);
  input.props.onChange({target:{value:' S, M, , XL '}});assert.deepEqual(changes[0],{...p,sizes:['S','M','XL']});assert.deepEqual(p,before);
 }
 for(const sizes of [undefined,null,false,0,'',[],['S','M'],[' S ','XL']]){
  const p=legacy(sizes),before=structuredClone(p),changes=[],nodes=elements(LegacyVariants({draft:p,onChange:next=>changes.push(next)}));assert.equal(nodes.some(n=>n.props.role==='alert'),false);assert.equal(nodes.find(n=>n.type==='input').props.value,Array.isArray(sizes)?sizes.join(', '):'');assert.deepEqual(p,before);assert.deepEqual(changes,[]);
 }
});
test('actual state/editor explicit size repair persists through API and migration restart while raw backup approval and PNG stay unchanged',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'round50-editor-sizes-'));let app;const store=await createStorage({dataDir:dir});t.after(async()=>{if(app)await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#ff3355'}}).png().toBuffer(),asset=await store.saveAsset({name:'history.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});const p=legacy('XL');p.artworkUrl=asset.url;p.mockupIds=['history'];const history={id:'history',title:'Saved original',productId:p.id,status:'approved',imageUrl:asset.url,createdAt:at,templateRecipe:{product:structuredClone(p)}};await store.upsert('products',p);await store.upsert('mockups',history);await store.close();app=await startServer({dataDir:dir});
 const state=await(await fetch(`http://127.0.0.1:${app.port}/api/state`)).json(),loaded=state.products.find(item=>item.id===p.id);assert.deepEqual(loaded,p);const backup=await app.store.get('catalogBackups','catalog-v1'),epoch=app.store.mutationVersion(),changes=[];
 const tree=LegacyVariants({draft:loaded,onChange:next=>changes.push(next)});assert.match(renderToStaticMarkup(tree),/cần sửa/i);assert.equal(app.store.mutationVersion(),epoch);assert.deepEqual(await app.store.get('products',p.id),p);
 elements(tree).find(n=>n.type==='input').props.onChange({target:{value:'Explicit XL'}});assert.deepEqual(loaded,p);const response=await fetch(`http://127.0.0.1:${app.port}/api/records/products`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(changes[0])});assert.equal(response.status,200,await response.clone().text());assert.deepEqual((await response.json()).sizes,['Explicit XL']);await app.close();app=await startServer({dataDir:dir});const migrated=await app.store.get('products',p.id);assert.equal(migrated.catalog.typeSnapshot.sizes[0].name,'Explicit XL');assert.deepEqual(await app.store.get('catalogBackups','catalog-v1'),backup);assert.deepEqual(await app.store.get('mockups','history'),history);assert.deepEqual(await fs.readFile(asset.path),bytes);
});
