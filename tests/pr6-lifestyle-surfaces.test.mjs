import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import ts from 'typescript';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {catalogLifestyleVisualState, catalogMockupVariants, hasValidCalendarMockupPage, isCurrentApprovedMockup, LIFESTYLE_PROJECTION} from '../shared/mockup-readiness.mjs';
import {resolvePrintSurface, layoutDrawsInk} from '../shared/print-layout.mjs';
import {updateCalendarYear} from '../shared/calendar.mjs';

const composition={backgroundUrl:'/assets/photo',quad:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],texture:0,shadow:0,opacity:100,displacement:0};
const create=(kind)=>createCatalogProduct(createProductType(kind,kind+'-type',kind),{id:'design',title:'Design',imageUrl:'/assets/source'},{id:kind+'-product'});
const lifestyle=(product,surfaceId)=>({id:'lifestyle',productId:product.id,imageUrl:'/assets/render',status:'approved',lifestyleRecipe:{...structuredClone(composition),version:1,projection:LIFESTYLE_PROJECTION,compositor:MOCKUP_COMPOSITOR,view:'front',surfaceId,product:structuredClone(product)}});
const native=(product,surfaceId)=>({id:'native',productId:product.id,imageUrl:'/assets/render',status:'approved',templateRecipe:{version:2,templateRevision:'native-alpha-v4',projection:MOCKUP_PROJECTION,compositor:MOCKUP_COMPOSITOR,view:'front',surfaceId,product:structuredClone(product)}});

test('Lifestyle binds only the explicitly selected backpack pocket, never its native peer panel',()=>{
  const product=create('backpack');product.catalog.selectedSurfaceId='front-pocket';
  product.catalog.layouts[1].artworkUrl='/assets/pocket';
  const mockup=lifestyle(product,'front-pocket');
  const state=catalogLifestyleVisualState(product,mockup.lifestyleRecipe);
  assert.equal(state.surfaceId,'front-pocket');assert.equal(state.printed.surface.id,'front-pocket');
  assert.deepEqual(state.printed.layouts.map(layout=>layout.surfaceId),['front-pocket']);
  assert.ok(isCurrentApprovedMockup(mockup,product));
  const peer=structuredClone(product);peer.catalog.layouts[0].artworkUrl='/assets/different-main';peer.catalog.typeSnapshot.surfaces[0].widthMm+=20;
  assert.ok(isCurrentApprovedMockup(mockup,peer));
  const changed=structuredClone(product);changed.catalog.layouts[1].artworkUrl='/assets/different-pocket';
  assert.equal(isCurrentApprovedMockup(mockup,changed),false);
  const missing=structuredClone(product);missing.catalog.typeSnapshot.surfaces=missing.catalog.typeSnapshot.surfaces.filter(surface=>surface.id!=='front-pocket');
  assert.equal(isCurrentApprovedMockup(mockup,missing),false);
  const invalid=structuredClone(mockup);invalid.lifestyleRecipe.surfaceId='unknown';assert.equal(isCurrentApprovedMockup(invalid,product),false);
});

test('calendar native and Lifestyle recipes require an explicit current front-page ID in both snapshots',()=>{
  const product=create('calendar');
  for(const createMockup of [lifestyle,native]) {
    const mockup=createMockup(product,'month-02');
    assert.ok(hasValidCalendarMockupPage(mockup.lifestyleRecipe??mockup.templateRecipe,product));
    assert.ok(isCurrentApprovedMockup(mockup,product));assert.ok(catalogMockupVariants(mockup,product).variantIds.length);
    for(const patch of [{surfaceId:undefined},{surfaceId:''},{surfaceId:'deleted-page'},{view:'back'}]) {
      const invalid=structuredClone(mockup);Object.assign(invalid.lifestyleRecipe??invalid.templateRecipe,patch);
      assert.equal(isCurrentApprovedMockup(invalid,product),false);
      assert.throws(()=>catalogMockupVariants(invalid,product),/calendar page|valid lifestyle print panel/);
    }
    const deletedCurrent=structuredClone(product);deletedCurrent.catalog.typeSnapshot.surfaces=deletedCurrent.catalog.typeSnapshot.surfaces.filter(surface=>surface.id!=='month-02');
    assert.equal(isCurrentApprovedMockup(mockup,deletedCurrent),false);
    const deletedSnapshot=structuredClone(mockup);const recipe=deletedSnapshot.lifestyleRecipe??deletedSnapshot.templateRecipe;
    recipe.product.catalog.typeSnapshot.surfaces=recipe.product.catalog.typeSnapshot.surfaces.filter(surface=>surface.id!=='month-02');
    assert.equal(isCurrentApprovedMockup(deletedSnapshot,product),false);
  }
});

test('Lifestyle calendar preserves selected month, resolved automatic ink and year while ignoring other pages',()=>{
  const product=create('calendar');product.catalog.selectedSurfaceId='month-02';
  const mockup=lifestyle(product,'month-02');
  const state=catalogLifestyleVisualState(product,mockup.lifestyleRecipe);
  assert.equal(state.printed.surface.id,'month-02');assert.equal(state.calendarYear,product.catalog.typeSnapshot.calendarYear);
  assert.deepEqual(state.printed.layouts.map(layout=>layout.surfaceId),['month-02']);
  const peer=structuredClone(product);peer.catalog.layouts.find(layout=>layout.surfaceId==='cover').layers[0].src='/assets/other-cover';
  assert.ok(isCurrentApprovedMockup(mockup,peer));
  const changed=structuredClone(product);changed.catalog=updateCalendarYear(changed.catalog,changed.catalog.typeSnapshot.calendarYear+1);
  assert.equal(isCurrentApprovedMockup(mockup,changed),false);
  const dark=structuredClone(product);dark.catalog.variants.filter(v=>v.colorId===dark.catalog.selectedColorId).forEach(v=>v.colorHex='#000000');
  const darkRecipe=lifestyle(dark,'month-02');
  const darkState=catalogLifestyleVisualState(dark,darkRecipe.lifestyleRecipe);
  assert.ok(darkState.printed.layouts[0].layers.filter(layer=>layer.type==='text').every(layer=>layer.fill==='#ffffff'));
  assert.notDeepEqual(darkState,state);assert.equal(isCurrentApprovedMockup(mockup,dark),false);
});

test('actual Mockups UI disables calendar Back and resets stale Back state before preview/export',async()=>{
  const text=await fs.readFile(new URL('../src/pages/Mockups.tsx',import.meta.url),'utf8');
  const ast=ts.createSourceFile('Mockups.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let effect;const selection={};
  function visit(node) {
    if(ts.isCallExpression(node)&&node.expression.getText(ast)==='useEffect'&&node.arguments[0]?.getText(ast).includes('setLifestyleView(\'front\')'))effect=node.arguments[0];
    if(ts.isVariableDeclaration(node)&&['templateSurface','lifestyleSelection'].includes(node.name.getText(ast)))selection[node.name.getText(ast)]=node.initializer;
    ts.forEachChild(node,visit);
  }
  visit(ast);assert.ok(effect);
  const result={};
  const bindings={calendar:true,lifestyleCalendar:true,templateView:'back',lifestyleView:'back',setTemplateView:v=>{result.template=v;},setLifestyleView:v=>{result.lifestyle=v;},setTemplateSurfaceId:v=>{result.templateId=v;},setLifestyleSurfaceId:v=>{result.lifestyleId=v;}};
  const compiled=ts.transpileModule('return '+effect.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  Function(...Object.keys(bindings),compiled)(...Object.values(bindings))();
  assert.equal(result.template,'front');assert.equal(result.lifestyle,'front');assert.equal(result.templateId,undefined);assert.equal(result.lifestyleId,undefined);
  const calendarProduct=create('calendar');
  const evaluate=(node,context)=>Function(...Object.keys(context),ts.transpileModule('return '+node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(...Object.values(context));
  assert.equal(evaluate(selection.templateSurface,{templateProduct:calendarProduct,templateView:'back',templateSurfaceId:undefined,resolvePrintSurface}),undefined);
  const helperText=await fs.readFile(new URL('../src/lib/lifestyle-catalog.ts',import.meta.url),'utf8');
  const helperAst=ts.createSourceFile('lifestyle-catalog.ts',helperText,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const helper=helperAst.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='lifestyleSurface');
  const helperCode=ts.transpileModule(helper.getText(helperAst).replace('export ',''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const lifestyleSurface=Function('resolvePrintSurface','layoutDrawsInk','hasValidCalendarMockupPage',helperCode+';return lifestyleSurface;')(resolvePrintSurface,layoutDrawsInk,hasValidCalendarMockupPage);
  assert.equal(evaluate(selection.lifestyleSelection,{lifestyleProduct:calendarProduct,lifestyleView:'back',lifestyleSurfaceId:undefined,lifestyleSurface}),undefined,'Back state cannot throw during the first calendar render');
  assert.match(text,/kind !== 'poster' && !calendar/);assert.match(text,/catalogLifestyle && !lifestyleCalendar && <Segmented/);
});
