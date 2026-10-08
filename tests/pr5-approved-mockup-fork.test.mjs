import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import ts from 'typescript';
import {startServer} from '../server/index.mjs';
import {createCatalogProduct, createProductType, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, mockupCompositor, mockupProjection, hasCatalogSnapshot} from '../shared/catalog.mjs';
import {catalogLifestyleVisualState, LIFESTYLE_PROJECTION} from '../shared/mockup-readiness.mjs';

function callback(name, bindings, file = '../src/pages/Mockups.tsx') {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) expression = node.getText(ast).replace(/^export /, '');
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(expression, `${name} exists`);
  const code = ts.transpileModule(`const result = ${expression};`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings), `${code}\nreturn result;`)(...Object.values(bindings));
}
const isApproved = callback('isApproved', {});
const createCatalogLifestyleRecipe = callback('createCatalogLifestyleRecipe', {MOCKUP_COMPOSITOR, LIFESTYLE_PROJECTION}, '../src/lib/lifestyle-catalog.ts');
const quad = [{x: .3, y: .3}, {x: .7, y: .3}, {x: .7, y: .7}, {x: .3, y: .7}];
const composition = {backgroundUrl: '/lifestyle/model.png', backgroundName: 'Model', quad, texture: 34, shadow: 0, displacement: 9, opacity: 94};
function freeze(value) {
  if (value && typeof value === 'object') {Object.values(value).forEach(freeze); Object.freeze(value);}
  return value;
}

for (const mode of ['template', 'lifestyle', 'legacy-lifestyle']) {
  for (const status of ['approved', 'ready', 'draft']) {
    test(`${mode}: reopened ${status} preserves approved history and subsequent draft saves update only the draft`, async t => {
      const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-approved-fork-'));
      const app = await startServer({dataDir});
      t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
      const base = `http://127.0.0.1:${app.port}`;
      const api = async (route, body) => {
        const response = await fetch(base + route, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
        const value = await response.json();
        assert.ok(response.ok, JSON.stringify(value));
        return value;
      };
      const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#19c8e5'}}).webp().toBuffer();
      const editedBytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#993322'}}).webp().toBuffer();
      const originalAsset = await api('/api/assets', {name: 'original.webp', dataUrl: 'data:image/webp;base64,' + bytes.toString('base64')});
      const product = createCatalogProduct(createProductType('tshirt'), {id: 'design', title: 'Design', imageUrl: originalAsset.url}, {id: 'product'});
      await app.store.upsert('products', product);
      const recipe = mode === 'template'
        ? {templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', product: structuredClone(product)}}
        : mode === 'lifestyle'
          ? {lifestyleRecipe: createCatalogLifestyleRecipe(product, 'front', composition)}
          : {recipe: {version: 2, ...composition, productSnapshot: {title: product.title, artworkUrl: product.artworkUrl, placement: product.placement, exportWidth: 1800, exportHeight: 2400}}};
      const original = {id: 'historical', title: 'Historical image', productId: product.id, imageUrl: originalAsset.url, status, source: mode === 'template' ? 'product-template' : 'upload', createdAt: '2020-01-01T00:00:00.000Z', ...recipe};
      await app.store.upsert('mockups', original);
      const frozen = freeze(await app.store.get('mockups', original.id));
      const savedProduct = await app.store.get('products', product.id);
      const env = {products: [product], product, state: {mockups: [frozen]}, api, newId: randomUUID, saveRecord: (collection, record) => api(`/api/records/${collection}`, record), isApproved, createCatalogLifestyleRecipe, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, LIFESTYLE_PROJECTION, mockupCompositor, mockupProjection, catalogLifestyleVisualState, hasCatalogSnapshot,
        assetIdFromUrl: callback('assetIdFromUrl', {}), fileTitle: callback('fileTitle', {}), validateQuad: () => '', normalizeQuad: value => structuredClone(value), isRecipeOutdated: () => false,
        window: {scrollTo() {}}, File, finalCanvas: async () => ({width: 8, height: 8}), renderProductMockup: async () => ({width: 8, height: 8}), canvasToBlob: async () => new Blob([editedBytes], {type: 'image/webp'}), fileDataUrl: async file => 'data:image/webp;base64,' + Buffer.from(await file.arrayBuffer()).toString('base64')};
      const notices = [];
      env.studio = {notify: (message, options) => notices.push({message, options}), refresh: async () => {env.state.mockups = await app.store.list('mockups');}};
      for (const key of ['productId', 'templateView', 'templateSnapshot', 'templateEditingId', 'templateWarning', 'tab', 'background', 'maskUrl', 'quad', 'texture', 'shadow', 'opacity', 'displacement', 'snapshot', 'lifestyleSnapshot', 'lifestyleView', 'editingMockupId', 'showComposite', 'recipeWarning', 'recipeVersion', 'busy']) {
        env['set' + key[0].toUpperCase() + key.slice(1)] = value => {env[key] = value;};
      }
      callback('openRecipe', env)(frozen);
      assert.equal(mode === 'template' ? env.templateEditingId : env.editingMockupId, original.id, 'actual reopen callback selects the historical source');
      if (mode === 'template') env.templateSnapshot.mockupBackgroundColor = '#993322';
      else env.texture += 5;
      const save = async () => {
        env.templateProduct = env.templateSnapshot ?? product;
        env.lifestyleProduct = env.lifestyleSnapshot ?? product;
        env.catalogLifestyle = !env.snapshot && !!env.lifestyleProduct.catalog;
        env.artworkUrl = env.snapshot?.artworkUrl ?? product.artworkUrl;
        env.manualPlacement = env.snapshot?.placement ?? product.placement;
        env.manualExportWidth = env.snapshot?.exportWidth ?? 1800;
        env.manualExportHeight = env.snapshot?.exportHeight ?? 2400;
        await callback(mode === 'template' ? 'exportTemplate' : 'exportWebp', env)(true);
        assert.equal(notices.some(notice => notice.options?.error), false, JSON.stringify(notices));
      };
      await save();
      const draftId = mode === 'template' ? env.templateEditingId : env.editingMockupId;
      if (status !== 'draft') {
        assert.notEqual(draftId, original.id, 'approved source must fork into a fresh draft ID');
        assert.deepEqual(await app.store.get('mockups', original.id), frozen, 'record, image URL, approval, and recipe are immutable');
        assert.equal((await app.store.list('mockups')).length, 2, 'history remains beside the new draft');
      } else {
        assert.equal(draftId, original.id, 'editing a draft continues updating that draft');
        assert.equal((await app.store.list('mockups')).length, 1);
      }
      const draft = await app.store.get('mockups', draftId);
      assert.equal(draft.status, 'draft');
      assert.notEqual(draft.imageUrl, original.imageUrl);
      assert.deepEqual(Buffer.from(await (await fetch(base + draft.imageUrl)).arrayBuffer()), editedBytes, 'new draft stores the edited pixels');
      assert.notDeepEqual(draft.templateRecipe ?? draft.lifestyleRecipe ?? draft.recipe, frozen.templateRecipe ?? frozen.lifestyleRecipe ?? frozen.recipe, 'edited recipe belongs to the draft');
      if (status !== 'draft') assert.notEqual(draft.createdAt, frozen.createdAt, 'new draft receives its own creation time');
      else assert.equal(draft.createdAt, frozen.createdAt);
      assert.deepEqual(Buffer.from(await (await fetch(base + original.imageUrl)).arrayBuffer()), bytes, 'original image bytes remain readable');
      await save();
      const edited = await app.store.get('mockups', draftId);
      assert.notEqual(edited.imageUrl, draft.imageUrl, 'the second save replaces only the draft pixels');
      assert.equal(mode === 'template' ? env.templateEditingId : env.editingMockupId, draftId);
      assert.equal((await app.store.list('mockups')).length, status === 'draft' ? 1 : 2);
      if (status !== 'draft') assert.deepEqual(await app.store.get('mockups', original.id), frozen);
      assert.deepEqual(await app.store.get('products', product.id), savedProduct, 'saving media leaves product history and references unchanged');
    });
  }
}
