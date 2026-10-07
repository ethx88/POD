import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import {createCatalogProduct,createProductType} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';

const KEY='pod-studio-catalog-batch-v1';
const React={createElement(type,props,...children){return {type,props:{...props,children}};}};
function find(node,predicate) {
 if(!node||typeof node!=='object')return;
 if(Array.isArray(node)){for(const child of node){const result=find(child,predicate);if(result)return result;}return;}
 return predicate(node)?node:find(node.props?.children,predicate);
}
// Execute the production component and its real callbacks; deterministic hooks settle its effects on refresh.
function harness(studio,saved,api=async()=>({products:[],errors:[]})) {
 const source=ts.createSourceFile('ApplyDesign.tsx',readFileSync(new URL('../src/pages/ApplyDesign.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ApplyDesignPage');
 const code=ts.transpileModule('const component = '+declaration.getText(source).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
 const states=[],dependencies=[],effects=[],storage=new Map([[KEY,JSON.stringify(saved)]]);
 let stateIndex,effectIndex,changed=false,idCalls=0;
 const bindings={React,createCatalogProduct,KEY,useStudio:()=>studio,useState(initial){const index=stateIndex++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return [states[index],update=>{const value=typeof update==='function'?update(states[index]):update;if(value!==states[index])changed=true;states[index]=value;}];},useEffect(callback,deps){const index=effectIndex++;if(!dependencies[index]||deps.some((value,i)=>value!==dependencies[index][i])){dependencies[index]=deps;effects.push(callback);}},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},newId:()=>`new-${++idCalls}`,api,ArrowLeft:'left',ArrowRight:'right',Check:'check',Layers:'layers',LoaderCircle:'loader',ProductPreview:'preview',PRODUCT_LABELS:{tshirt:'Tshirt'},frontZone:()=>[],batchPriceRange:()=>''};
 const component=Function(...Object.keys(bindings),code+';return component;')(...Object.values(bindings));
 return {get draft(){return states[0];},get saved(){return JSON.parse(storage.get(KEY)||'null');},get busy(){return states[1];},get idCalls(){return idCalls;},render(){let tree,turns=0;do{changed=false;stateIndex=effectIndex=0;tree=component({onBack(){}});while(effects.length)effects.shift()();assert.ok(++turns<10,'component effects settle');}while(changed);return tree;}};
}
function fixture(step=3) {
 const type=createProductType('tshirt','ready-options');
 const design={id:'design',title:'Design',imageUrl:'',createdAt:'2026-10-08',tags:[]};
 const item={typeId:type.id,productId:'retry-product',colorIds:[type.colors[0].id,'removed-color',type.colors[1].id],sizeIds:[type.sizes[0].id,'removed-size',type.sizes[1].id]};
 const saved={id:'retry-batch',designId:design.id,step,items:[item],completed:['created-history','archived-history']};
 const studio={state:{productTypes:[type],designs:[design,{...design,id:'other',title:'Other'}],products:[]},refresh:async()=>{},notify(){},openEditor(){}};
 return {type,design,item,saved,studio};
}
const createButton=tree=>find(tree,node=>node.type==='button'&&node.props.onClick?.constructor.name==='AsyncFunction');
const continueButton=tree=>find(tree,node=>node.type==='button'&&node.props.children.includes('Tiếp tục'));
const optionButton=(tree,label)=>find(tree,node=>node.type==='button'&&'aria-pressed' in node.props&&node.props.children.includes(label));

test('restoration intersects both option arrays without changing retry identities, chosen order or completed history',()=>{
 const f=fixture(),before=structuredClone(f.saved),h=harness(f.studio,f.saved);
 const tree=h.render();
 const expected={...before,items:[{...before.items[0],colorIds:[f.type.colors[0].id,f.type.colors[1].id],sizeIds:[f.type.sizes[0].id,f.type.sizes[1].id]}]};
 assert.deepEqual(h.draft,expected);assert.deepEqual(h.saved,expected);assert.deepEqual(f.saved,before);
 assert.equal(h.idCalls,0);assert.equal(createButton(tree).props.disabled,false);
 const settled=h.draft;h.render();assert.equal(h.draft,settled,'unchanged options do not rewrite the batch');
});

test('refresh removes invisible option IDs, preserves empty user selections and permits choosing current options again',()=>{
 const f=fixture(2);f.saved.items[0].colorIds=[f.type.colors[0].id];f.saved.items[0].sizeIds=[f.type.sizes[0].id];
 const h=harness(f.studio,f.saved);h.render();
 const refreshed=structuredClone(f.type);refreshed.colors=refreshed.colors.slice(1);refreshed.sizes=refreshed.sizes.slice(1);refreshed.combinations=refreshed.combinations.filter(combo=>refreshed.colors.some(color=>color.id===combo.colorId)&&refreshed.sizes.some(size=>size.id===combo.sizeId));
 f.studio.state.productTypes=[refreshed];let tree=h.render();
 assert.deepEqual(h.draft.items[0].colorIds,[]);assert.deepEqual(h.draft.items[0].sizeIds,[]);assert.equal(continueButton(tree).props.disabled,true);
 assert.equal(h.draft.id,f.saved.id);assert.equal(h.draft.items[0].productId,f.item.productId);assert.deepEqual(h.draft.completed,f.saved.completed);
 optionButton(tree,refreshed.colors[0].name).props.onClick();tree=h.render();assert.equal(continueButton(tree).props.disabled,true);
 optionButton(tree,refreshed.sizes[0].name).props.onClick();tree=h.render();assert.equal(continueButton(tree).props.disabled,false);
 assert.deepEqual(h.draft.items[0].colorIds,[refreshed.colors[0].id]);assert.deepEqual(h.draft.items[0].sizeIds,[refreshed.sizes[0].id]);
 continueButton(tree).props.onClick();assert.equal(h.render().type,'section');assert.equal(h.draft.step,3);assert.equal(createButton(h.render()).props.disabled,false);
});

test('busy creation freezes its payload until reconciliation and retries with the same batch and product identity',async()=>{
 const f=fixture();f.saved.items[0].colorIds=f.type.colors.slice(0,2).map(color=>color.id);f.saved.items[0].sizeIds=f.type.sizes.slice(0,2).map(size=>size.id);
 let release;const pending=new Promise(resolve=>{release=resolve;});const payloads=[];
 const h=harness(f.studio,f.saved,async(route,body)=>{assert.equal(route,'/api/catalog/batch');payloads.push(structuredClone(body));return payloads.length===1?pending:{products:[],errors:[]};});
 const work=createButton(h.render()).props.onClick();h.render();assert.equal(h.busy,true);
 const refreshed=structuredClone(f.type);refreshed.colors=refreshed.colors.slice(1);refreshed.sizes=refreshed.sizes.slice(1);refreshed.combinations=refreshed.combinations.filter(combo=>refreshed.colors.some(color=>color.id===combo.colorId)&&refreshed.sizes.some(size=>size.id===combo.sizeId));
 f.studio.state.productTypes=[refreshed];h.render();
 assert.deepEqual(h.draft.items,f.saved.items);assert.deepEqual(h.saved.items,f.saved.items);
 assert.deepEqual(payloads[0],{batchId:f.saved.id,designId:f.saved.designId,items:f.saved.items});
 release({products:[],errors:[{typeId:f.type.id,error:'Retry with refreshed options'}]});await work;const retryTree=h.render();
 assert.equal(h.busy,false);assert.deepEqual(h.draft.items[0].colorIds,[f.type.colors[1].id]);assert.deepEqual(h.draft.items[0].sizeIds,[f.type.sizes[1].id]);
 assert.equal(createButton(retryTree).props.disabled,false);await createButton(retryTree).props.onClick();h.render();
 assert.equal(payloads[1].batchId,payloads[0].batchId);assert.equal(payloads[1].items[0].productId,payloads[0].items[0].productId);assert.equal(h.idCalls,0);assert.deepEqual(h.draft.completed,f.saved.completed);
});

test('restored valid selections reach the actual batch API without unknown options and preserve persisted history',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pod-round26-options-')),app=await startServer({dataDir:dir});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const f=fixture();await app.store.upsert('productTypes',f.type);await app.store.upsert('designs',f.design);
 const calls=[];
 const call=async(route,body)=>{calls.push(structuredClone(body));const response=await fetch(`http://127.0.0.1:${app.port}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(response.status,200);const data=await response.json();assert.deepEqual(data.errors,[]);return data;};
 const initial=await call('/api/catalog/batch',{batchId:f.saved.id,designId:f.design.id,items:[{...f.item,colorIds:[f.type.colors[0].id,f.type.colors[1].id],sizeIds:[f.type.sizes[0].id,f.type.sizes[1].id]}]});
 const history=initial.products[0];f.studio.state.products=[history];
 const h=harness(f.studio,f.saved,call);await createButton(h.render()).props.onClick();h.render();
 assert.deepEqual(await app.store.get('products',history.id),history);assert.equal((await app.store.list('products')).length,1);
 assert.equal(calls[1].batchId,f.saved.id);assert.equal(calls[1].items[0].productId,f.item.productId);assert.deepEqual(calls[1].items[0].colorIds,[f.type.colors[0].id,f.type.colors[1].id]);assert.deepEqual(calls[1].items[0].sizeIds,[f.type.sizes[0].id,f.type.sizes[1].id]);
 assert.deepEqual(h.draft.completed,[...f.saved.completed,history.id]);
});

test('changing design after option reconciliation refreshes identities only for the new design',()=>{
 const f=fixture(0),h=harness(f.studio,f.saved);const tree=h.render();
 find(tree,node=>node.type==='button'&&node.props.children.some(child=>child?.type==='strong'&&child.props.children.includes('Other'))).props.onClick();h.render();
 assert.equal(h.draft.designId,'other');assert.notEqual(h.draft.id,f.saved.id);assert.notEqual(h.draft.items[0].productId,f.item.productId);assert.deepEqual(h.draft.completed,[]);
 assert.deepEqual(h.draft.items[0].colorIds,[f.type.colors[0].id,f.type.colors[1].id]);assert.deepEqual(h.draft.items[0].sizeIds,[f.type.sizes[0].id,f.type.sizes[1].id]);
});
