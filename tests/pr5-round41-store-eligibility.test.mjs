import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import ts from 'typescript';
import {countCurrentApprovedMockups,isCurrentApprovedMockup,mockupDrawsInk} from '../shared/mockup-readiness.mjs';
import {createCatalogProduct,createProductType,hasCatalogSnapshot,MOCKUP_COMPOSITOR,MOCKUP_PROJECTION} from '../shared/catalog.mjs';

const source=await fs.readFile(new URL('../src/pages/Connections.tsx',import.meta.url),'utf8');const ast=ts.createSourceFile('Connections.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const functions=new Set(['StoresPage','SyncDraftModal','normalizeOrderDomain','orderStoreScope']);
const variables=new Set(['approvedCount','productCanSync','productNeedsCatalogRepair','productEligibleForSync','storeIdentity']);
const selected=ast.statements.filter(node=>(ts.isFunctionDeclaration(node)&&functions.has(node.name?.text))||(ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>variables.has(item.name.getText(ast))))).map(node=>node.getText(ast).replace(/^export /,'')).join('\n');
const code=ts.transpileModule(selected,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
const names=[...new Set(ast.statements.filter(ts.isImportDeclaration).flatMap(node=>node.importClause?.namedBindings&&ts.isNamedImports(node.importClause.namedBindings)?node.importClause.namedBindings.elements.map(item=>item.name.text):[]))];
const shop={id:'shop',name:'Shop',domain:'fixture.myshopify.com'};
function tree(node){return !node||typeof node!=='object'?[]:[node,...(node.children||[]).flat(Infinity).flatMap(tree)];}
function text(node){return node==null||typeof node==='boolean'?'':typeof node==='object'?(node.children||[]).flat(Infinity).map(text).join(''):String(node);}
function product(id,status='ready'){const p=createCatalogProduct(createProductType('tshirt'),{id:'design',title:'Design',imageUrl:''},{id});p.status=status;return p;}
function harness(products,mockups,view='grid',hash=''){
 const state={products,mockups,stores:[shop],orders:[],mockupApprovals:products.filter(p=>p.catalog).map(p=>({productId:p.id,productRevision:p.revision??0,mockupIds:mockups.filter(m=>isCurrentApprovedMockup(m,p)&&mockupDrawsInk(m,p)).map(m=>m.id)}))},notices=[],setters=[],calls=[];let cursor=0;
 const React={Fragment:'Fragment',createElement:(type,props,...children)=>({type,props:props||{},children})};
 const studio={state,search:'',view,setView(){},refresh:async()=>{},notify:(...args)=>notices.push(args)};
 const values=Object.fromEntries(names.map(name=>[name,name]));Object.assign(values,{hasCatalogSnapshot,countCurrentApprovedMockups,useStudio:()=>studio,matches:()=>true,useState:initial=>{const index=cursor++;return [typeof initial==='function'?initial():initial,next=>setters.push({index,next})];},api:async(route,body)=>{calls.push({route,body});return {remoteTitle:'Remote',remoteUpdatedAt:'2026-10-08T00:00:00Z',status:'DRAFT',localTitle:'Local'};},dateLabel:x=>x,dateTimeLabel:x=>x});
 const component=Function('React','window',...names,code+';return {StoresPage,SyncDraftModal};')(React,{location:{hash}},...names.map(name=>values[name]));
 return {state,notices,setters,calls,renderStores(){cursor=0;return component.StoresPage();},renderModal(){cursor=0;return component.SyncDraftModal({store:shop,onClose(){calls.push({closed:true});}});}};
}
function syncAction(nodes,view){return nodes.find(node=>view==='grid'?node.type==='button'&&text(node)==='Đồng bộ':node.type==='IconButton'&&node.props.label==='Đồng bộ');}

test('actual store cards and table reject preserved Ready malformed catalogs and cannot open an empty synchronization modal',()=>{
 const bad=product('bad');delete bad.catalog.typeSnapshot.kind;assert.equal(hasCatalogSnapshot(bad),false);const before=structuredClone(bad),mockups=[{id:'proof',productId:bad.id,status:'approved'}];
 for(const view of ['grid','table']){const h=harness([bad],mockups,view),nodes=tree(h.renderStores()),sync=syncAction(nodes,view);assert.ok(sync);assert.equal(sync.props.disabled,true);assert.ok(nodes.some(node=>node.props.role==='alert'&&/catalog/i.test(text(node))));sync.props.onClick();assert.ok(!h.setters.some(item=>item.index===3),'disabled action also gates its callback');assert.ok(h.notices.some(args=>/catalog/i.test(args[0])));if(view==='grid'){const counts=nodes.filter(node=>node.type==='div'&&text(node).startsWith('Sản phẩm đủ điều kiện'));assert.ok(counts.some(node=>text(node)==='Sản phẩm đủ điều kiện0'));}assert.deepEqual(bad,before);assert.deepEqual(h.state.mockups,mockups);}
});
test('actual store count, action and modal use the same eligibility for valid Ready, Synced and catalog-less legacy records',async()=>{
 const ready=product('ready'),synced=product('synced','synced'),bad=product('bad'),legacy={id:'legacy',title:'Legacy',status:'ready',price:20,artworkUrl:'/samples/ink.png'},draft=product('draft','draft');delete bad.catalog.layouts;
 for(const p of [ready,synced,draft]){p.artworkUrl='/samples/ink.png';p.catalog.layouts[0].artworkUrl=p.artworkUrl;}
 const products=[ready,synced,bad,legacy,draft],before=structuredClone(products),mockups=products.map(p=>({id:`proof-${p.id}`,productId:p.id,imageUrl:'/samples/proof.webp',status:p.id==='legacy'?'ready':'approved',...(hasCatalogSnapshot(p)?{templateRecipe:{version:2,templateRevision:'native-alpha-v4',compositor:MOCKUP_COMPOSITOR,projection:MOCKUP_PROJECTION,view:'front',product:structuredClone({...p,artworkUrl:'/samples/ink.png',catalog:{...p.catalog,layouts:p.catalog.layouts.map((l,i)=>i===0?{...l,artworkUrl:'/samples/ink.png'}:l)}})}}:{})}));
 for(const view of ['grid','table']){const h=harness(products,mockups,view),nodes=tree(h.renderStores()),sync=syncAction(nodes,view);assert.equal(sync.props.disabled,false);sync.props.onClick();assert.deepEqual(h.setters.find(item=>item.index===3).next,shop);if(view==='grid')assert.ok(nodes.some(node=>node.type==='div'&&text(node)==='Sản phẩm đủ điều kiện3'));const modal=tree(h.renderModal());const select=modal.find(node=>node.type==='select');assert.equal(select.props.value,'ready');assert.equal(modal.find(node=>node.type==='option'&&node.props.value==='bad').props.disabled,true);
 const submit=modal.find(node=>node.type==='form');await submit.props.onSubmit({preventDefault(){}});assert.deepEqual(h.calls[0],{route:'/api/stores/shop/sync',body:{productId:'ready',publish:false}});const reconcile=modal.find(node=>node.type==='button'&&text(node)==='Kiểm tra thay đổi trên Shopify');assert.equal(reconcile.props.disabled,false);await reconcile.props.onClick();assert.ok(h.calls.some(call=>call.route==='/api/stores/shop/reconcile'&&call.body.productId==='ready'));assert.deepEqual(products,before);}
});
test('actual direct modal selection of historical malformed catalog remains repair-only and emits no sync or reconcile request',async()=>{
 const bad=product('bad');delete bad.catalog.typeSnapshot.surfaces[0].widthMm;const h=harness([bad],[{productId:'bad',status:'approved'}],'grid','#stores?product=bad'),before=structuredClone(h.state);const nodes=tree(h.renderModal());assert.ok(nodes.some(node=>node.props.role==='alert'&&/catalog/i.test(text(node))));const submit=nodes.find(node=>node.type==='form');await submit.props.onSubmit({preventDefault(){}});assert.deepEqual(h.calls,[]);const reconcile=nodes.find(node=>node.type==='button'&&text(node)==='Kiểm tra thay đổi trên Shopify');assert.equal(reconcile.props.disabled,true);await reconcile.props.onClick();assert.deepEqual(h.calls,[]);assert.deepEqual(h.state,before);
});
