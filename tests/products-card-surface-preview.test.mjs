import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {createProductType,createCatalogProduct,hasCatalogSnapshot,validateCatalogProduct} from '../shared/catalog.mjs';
const source=ts.createSourceFile('Products.tsx',readFileSync(new URL('../src/pages/Products.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(root,pred){const out=[];function walk(n){if(pred(n))out.push(n);ts.forEachChild(n,walk)}walk(root);return out}
const one=(xs,n)=>{assert.equal(xs.length,1,n);return xs[0]};
const fn=n=>one(find(source,x=>ts.isFunctionDeclaration(x)&&x.name?.text===n),n);
const card=fn('ProductCard'),preview=one(find(card,x=>ts.isJsxSelfClosingElement(x)&&x.tagName.getText(source)==='ProductPreview'),'ProductCard ProductPreview');
const helper=find(source,x=>ts.isFunctionDeclaration(x)&&x.name?.text==='productCardPreviewProps');assert.ok(helper.length<=1);
const locals=find(card,x=>ts.isVariableStatement(x)&&x.declarationList.declarations.some(d=>d.name.getText(source)==='preview'));assert.ok(locals.length<=1);
const props=preview.attributes.properties.map(a=>ts.isJsxSpreadAttribute(a)?'...'+a.expression.getText(source):a.name.getText(source)+':'+(a.initializer?.expression?.getText(source)??'true')).join(',');
const evaluate=ts.transpileModule([fn('readableCatalog').getText(source),...helper.map(n=>n.getText(source)),`function evaluate(product: any){${locals.map(n=>n.getText(source)).join('\n')}return {${props}};}`].join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const cardProps=Function('hasCatalogSnapshot',evaluate+'\nreturn evaluate;')(hasCatalogSnapshot);
const F='/assets/11111111-1111-4111-8111-111111111111',B='/assets/22222222-2222-4222-8222-222222222222',L='/assets/33333333-3333-4333-8333-333333333333';
const front={x:.2,y:.2,width:.6,height:.6,rotation:0},back={x:.48,y:.14,width:.36,height:.44,rotation:0},auth={x:.12,y:.4,width:.4,height:.36,rotation:0};
function create(kind='tshirt'){const type=createProductType(kind,'qa-type-'+kind);const p=createCatalogProduct(type,{id:'qa-design',title:'QA synthetic',imageUrl:F,createdAt:'2027-01-01T00:00:00Z',tags:[]},{id:'qa-product'});p.artworkUrl=F;p.backArtworkUrl=B;if(kind==='tshirt'){p.placement={...front};p.backPlacement={...back}}return p}
function actual(p){const before=structuredClone(p);const x=cardProps(p);assert.deepEqual(p,before);return x}
function assertSide(p,x,view,surfaceId,catalog){assert.equal(x.view??'front',view);assert.equal(x.surfaceId,surfaceId);assert.equal(x.catalog,catalog);assert.equal(x.artworkUrl,view==='back'?p.backArtworkUrl??'':p.artworkUrl);assert.equal(x.placement,view==='back'?p.backPlacement??p.placement:p.placement);assert.equal(x.kind,p.kind);assert.equal(x.color,p.color)}
test('back-only selected authoritative catalog keeps layout and supplies the matching back view and flat fallback',()=>{const p=create();p.catalog.selectedSurfaceId='back';const l=p.catalog.layouts.find(x=>x.surfaceId==='back');l.artworkUrl=L;l.placement={...auth};assert.equal(validateCatalogProduct(p),p);const x=actual(p);assertSide(p,x,'back','back',p.catalog);assert.equal(x.catalog.layouts.find(x=>x.surfaceId==='back'),l);assert.notEqual(l.artworkUrl,x.artworkUrl);assert.notDeepEqual(l.placement,x.placement)});
test('back-only selected missing layout uses back artwork AND back placement',()=>{const p=create();p.catalog.selectedSurfaceId='back';p.catalog.layouts=p.catalog.layouts.filter(x=>x.surfaceId!=='back');assert.equal(validateCatalogProduct(p),p);const x=actual(p);assertSide(p,x,'back','back',p.catalog);assert.notEqual(x.artworkUrl,p.artworkUrl);assert.notDeepEqual(x.placement,p.placement)});
test('empty or absent flat back artwork stays empty, never front art',()=>{for(const missing of [false,true]){const p=create();p.catalog.selectedSurfaceId='back';p.catalog.layouts=p.catalog.layouts.filter(x=>x.surfaceId!=='back');if(missing)delete p.backArtworkUrl;else p.backArtworkUrl='';delete p.backPlacement;assert.equal(validateCatalogProduct(p),p);const x=actual(p);assertSide(p,x,'back','back',p.catalog);assert.equal(x.artworkUrl,'')}});
test('explicit selected front remains front',()=>{const p=create();p.catalog.selectedSurfaceId='front';assertSide(p,actual(p),'front','front',p.catalog)});
test('missing selected surface remains default front',()=>{const p=create();delete p.catalog.selectedSurfaceId;assertSide(p,actual(p),'front',undefined,p.catalog)});
test('legacy front without readable catalog preserves original inputs',()=>{const p=create();delete p.catalog;assertSide(p,actual(p),'front',undefined,undefined)});
test('malformed unreadable catalog retains legacy front and repair path',()=>{const p=create();p.catalog.version=2;p.catalog.selectedSurfaceId='back';assert.equal(hasCatalogSnapshot(p),false);assertSide(p,actual(p),'front',undefined,undefined)});
test('unknown explicit surface is kept for the original renderer error, not hidden',()=>{const p=create();p.catalog.selectedSurfaceId='unknown';assert.equal(hasCatalogSnapshot(p),true);assert.throws(()=>validateCatalogProduct(p),/Invalid selected print surface/);assertSide(p,actual(p),'front','unknown',p.catalog)});
test('wrap supporting both views continues preferring front even if back is first',()=>{const p=create('mug');p.catalog.selectedSurfaceId='wrap';p.catalog.typeSnapshot.surfaces[0].views=['back','front'];assertSide(p,actual(p),'front','wrap',p.catalog)});
test('selected calendar month is still explicit front',()=>{const p=create('calendar');p.catalog.selectedSurfaceId='month-05';assertSide(p,actual(p),'front','month-05',p.catalog)});
