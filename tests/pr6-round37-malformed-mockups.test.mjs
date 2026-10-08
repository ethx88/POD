import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import * as catalog from '../shared/catalog.mjs';
import * as readiness from '../shared/mockup-readiness.mjs';
import * as layout from '../shared/print-layout.mjs';
import {startServer} from '../server/index.mjs';

const source=await fs.readFile(new URL('../src/pages/Mockups.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('Mockups.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const React={createElement:(type,props,...children)=>({type,props:props||{},children})};
function bindings(state,notices=[]){
 const result={};
 for(const node of ast.statements)if(ts.isImportDeclaration(node)&&node.importClause?.namedBindings&&ts.isNamedImports(node.importClause.namedBindings))for(const item of node.importClause.namedBindings.elements)result[item.name.text]=item.name.text;
 Object.assign(result,catalog,readiness,layout,{React,window:{location:{hash:'#mockups?product='+state.products[0]?.id},scrollTo:()=>{}},useStudio:()=>({state,search:'',view:'grid',notify:(...args)=>notices.push(args)}),useMemo:fn=>fn(),useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],useRef:initial=>({current:initial}),useEffect:()=>{},validateQuad:()=>'',byNewest:rows=>rows,matches:()=>true,lifestyleSurface:()=>undefined,dateLabel:value=>String(value)});
 return result;
}
function component(state,tab='template'){const args=bindings(state);let hook=0;const useState=args.useState;args.useState=initial=>hook++===0?[tab,()=>{}]:useState(initial);const text=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast)).join('\n').replace('export function MockupsPage','function MockupsPage');const code=ts.transpileModule(text,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(args),code+';return MockupsPage;')(...Object.values(args))();}
function nodes(tree){return !tree||typeof tree!=='object'?[]:[tree,...(tree.children||[]).flat(Infinity).flatMap(nodes)];}
function openRecipe(args){let declaration;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='openRecipe')declaration=node.getText(ast);ts.forEachChild(node,visit);}visit(ast);const code=ts.transpileModule(declaration,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(...Object.keys(args),code+';return openRecipe;')(...Object.values(args));}
const product=(kind='backpack')=>catalog.createCatalogProduct(catalog.createProductType(kind),{id:'d',title:'Design',imageUrl:'/samples/ink.png'},{id:'product'});
const stateFor=p=>({products:[p],mockups:[],connections:[],jobs:[],mockupApprovals:[]});

test('actual MockupsPage fails closed on persisted malformed catalog without changing raw records or historical PNG',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-malformed-mockups-'));let app=await startServer({dataDir:dir});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'#123456'}}).png().toBuffer(),asset=await app.store.saveAsset({name:'history.png',dataUrl:'data:image/png;base64,'+bytes.toString('base64')});
 for(const value of [{},true,'old-extra',[],{version:1,variants:{}}]){
  const p={...product(),catalog:value},history={id:'history',productId:p.id,title:'Historical PNG',imageUrl:asset.url,status:'approved',createdAt:'2020-01-01',templateRecipe:{version:2,view:'front',product:structuredClone(p)}};
  await app.store.upsert('products',p);await app.store.upsert('mockups',history);
  const response=await fetch(`http://127.0.0.1:${app.port}/api/state`);assert.equal(response.status,200);const state=await response.json(),tree=component(state),all=nodes(tree);
  assert.ok(all.some(node=>node.props.role==='alert'&&JSON.stringify(node.children).includes('catalog')));assert.equal(all.filter(node=>node.type==='ProductPreview').length,0);
  const buttons=all.filter(node=>node.type==='button'&&JSON.stringify(node.children).match(/Xuất WebP|Lưu bản nháp/));assert.ok(buttons.length>=2);assert.ok(buttons.every(node=>node.props.disabled));for(const button of buttons)await button.props.onClick();
  assert.ok(nodes(component(state,'saved')).some(node=>node.type==='img'&&node.props.src===asset.url),'saved historical PNG remains visible');
  assert.ok(nodes(component(state,'lifestyle')).some(node=>node.props.role==='alert'),'Lifestyle reports the same repair boundary');
  assert.deepEqual(await app.store.get('products',p.id),p);assert.deepEqual(await app.store.get('mockups',history.id),history);assert.deepEqual(await fs.readFile(asset.path),bytes);
 }
 const raw=await app.store.get('products','product'),history=await app.store.get('mockups','history');await app.close();app=await startServer({dataDir:dir});assert.deepEqual(await app.store.get('products',raw.id),raw);assert.deepEqual(await app.store.get('mockups',history.id),history);assert.deepEqual(await fs.readFile(asset.path),bytes);
});
test('actual recipe reopen rejects malformed snapshots and current products before changing composer state',()=>{
 const valid=product();
 for(const kind of ['templateRecipe','lifestyleRecipe'])for(const where of ['snapshot','current']){
  const captured=where==='snapshot'?{...valid,catalog:{}}:valid,current=where==='current'?{...valid,catalog:{}}:valid,notices=[],changes=[];
  const args=bindings(stateFor(current),notices);args.products=[current];args.studio={notify:(...values)=>notices.push(values)};
  for(const name of ['setProductId','setTemplateView','setTemplateSurfaceId','setTemplateSnapshot','setTemplateEditingId','setTemplateWarning','setTab','setLifestyleSurfaceId','setBackground','setMaskUrl','setQuad','setTexture','setShadow','setOpacity','setDisplacement','setSnapshot','setLifestyleSnapshot','setLifestyleView','setEditingMockupId','setShowComposite','setRecipeWarning'])args[name]=value=>changes.push([name,value]);
  const recipe={version:kind==='templateRecipe'?2:1,templateRevision:'native-alpha-v4',view:'front',product:captured,compositor:catalog.MOCKUP_COMPOSITOR,projection:kind==='templateRecipe'?catalog.MOCKUP_PROJECTION:readiness.LIFESTYLE_PROJECTION,quad:[{x:.1,y:.1},{x:.8,y:.1},{x:.8,y:.8},{x:.1,y:.8}]};
  const mockup={id:'old',productId:valid.id,[kind]:recipe},before=structuredClone(mockup);openRecipe(args)(mockup);assert.deepEqual(changes,[]);assert.match(notices[0][0],/catalog/);assert.equal(notices[0][1].error,true);assert.deepEqual(mockup,before);
 }
});
test('valid calendar, r2, multipanel and catalogless legacy still reach authoritative ProductPreview',()=>{
 for(const kind of ['calendar','backpack','pet-bowl','tshirt']){
  const p=product(kind);if(kind==='calendar')p.catalog.selectedSurfaceId='month-06';if(kind==='backpack')p.catalog.selectedSurfaceId='front-pocket';
  const before=structuredClone(p),all=nodes(component(stateFor(p))),preview=all.find(node=>node.type==='ProductPreview');assert.ok(preview,kind);assert.deepEqual(preview.props.catalog,p.catalog);assert.equal(preview.props.templateAssetRevision,p.templateAssetRevision);
  if(kind==='calendar'){assert.equal(preview.props.surfaceId,'month-06');assert.equal(all.filter(node=>node.type==='option'&&String(node.props.value).startsWith('month-')).length,12);}
  if(kind==='backpack')assert.equal(preview.props.surfaceId,'front-pocket');assert.deepEqual(p,before);
 }
 for(const value of [undefined,null]){const p={...product('tshirt'),catalog:value};assert.ok(nodes(component(stateFor(p))).some(node=>node.type==='ProductPreview'));}
});
