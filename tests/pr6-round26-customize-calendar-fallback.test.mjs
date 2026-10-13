import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import sharp from 'sharp';
import {startServer, completeProductSync} from '../server/index.mjs';
import {renderPrintArtworkView} from '../server/storefront.mjs';
import {createProductType, createCatalogProduct, validateCatalogProduct, hasCatalogSnapshot, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION} from '../shared/catalog.mjs';
import {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface} from '../shared/print-layout.mjs';

const source = readFileSync(new URL('../src/pages/Customize.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Customize.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = ast.statements.filter(ts.isFunctionDeclaration);
function load(name, bindings) {
  const node = declarations.find(node => node.name?.text === name);
  assert.ok(node, `actual ${name} declaration exists`);
  const compiled = ts.transpileModule(node.getText(ast).replace(/^export /, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}}).outputText;
  return Function(...Object.keys(bindings), `${compiled}\nreturn ${name};`)(...Object.values(bindings));
}
const customizationArtwork = load('customizationArtwork', {constrainSurfacePlacement, layersForColor, layersFromLayout, resolveLayoutArtwork, resolvePrintSurface});

function calendar(artworkUrl = '/photo.png') {
  const type = createProductType('calendar', 'round26-calendar-type');
  type.calendarYear = 2028;
  // Use arbitrary IDs and a month-first order to exercise the authoritative stored order.
  type.surfaces = type.surfaces.map(surface => ({...surface, id: `saved-${surface.id}`}));
  type.surfaces.unshift(type.surfaces.splice(2, 1)[0]);
  const product = createCatalogProduct(type, {id: 'design', title: 'Saved calendar', imageUrl: artworkUrl}, {id: 'round26-calendar'});
  delete product.catalog.selectedSurfaceId;
  for (const layout of product.catalog.layouts) {
    layout.layers.push({id: `personal-${layout.surfaceId}`, type: 'image', src: artworkUrl, x: .1, y: .1, width: .2, height: .2, rotation: 0, visible: true, locked: false});
  }
  product.slots = [{id: 'name', label: 'Name', type: 'text', required: false, maxLength: 30, fontSize: 20, x: .1, y: .7, width: .3, height: .1}];
  assert.equal(validateCatalogProduct(product), product);
  return product;
}

function component(product, services = {}) {
  const values = [product.id, product, '', 'shop', false, null, null];
  const refs = [], effects = [], composites = [], notifications = [];
  let stateIndex = 0;
  const studio = {state: {products: [product], stores: [{id: 'shop', name: 'Shop'}]}, notify: (...args) => notifications.push(args), refresh: async () => {}, ...services.studio};
  const empty = () => null;
  const PageHeader = props => React.createElement('header', null, props.actions);
  const render = load('CustomizePage', {
    React, useStudio: () => studio, customizationArtwork, hasCatalogSnapshot,
    useState: initial => {const index = stateIndex++; if (index >= values.length) values[index] = initial; return [values[index], change => {values[index] = typeof change === 'function' ? change(values[index]) : change;}];},
    useRef: initial => {const ref = {current: initial}; refs.push(ref); return ref;},
    useMemo: callback => callback(), useEffect: effect => effects.push(effect),
    ensureFontsReady: async () => {}, composeObjectUrl: async (layers, options) => {composites.push({layers, options}); return 'blob:actual-component-fixture';},
    PageHeader, Empty: empty, Copy: empty, ExternalLink: empty, Image: empty, Lock: empty, Save: empty, SlidersHorizontal: empty, Trash2: empty, Type: empty,
    newId: () => 'new-slot', saveRecord: services.saveRecord ?? (async () => {throw new Error('Unexpected save');}), api: services.api ?? (async () => {throw new Error('Unexpected API');}),
  });
  const tree = render();
  function elements(node, predicate, result = []) {
    if (!node || typeof node !== 'object') return result;
    if (Array.isArray(node)) {for (const item of node) elements(item, predicate, result); return result;}
    if (predicate(node)) result.push(node);
    elements(node.props?.children, predicate, result);
    elements(node.props?.actions, predicate, result);
    return result;
  }
  const buttons = elements(tree, node => node.type === 'button');
  function label(node) {return renderToStaticMarkup(React.createElement('span', null, node.props.children)).replace(/<[^>]+>/g, '');}
  return {tree, values, refs, effects, composites, notifications, button: text => {const result = buttons.find(node => label(node).includes(text)); assert.ok(result, `actual button ${text} exists`); return result;}, canvas: elements(tree, node => node.props?.className === 'customize-canvas checker')[0]};
}

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-round26-customize-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 12, height: 14, channels: 4, background: '#19c8e5'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'calendar.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const product = calendar(asset.url);
  const nativeFetch = globalThis.fetch;
  const requests = [];
  const api = async (route, body) => {
    requests.push(route);
    const response = await nativeFetch(`http://127.0.0.1:${app.port}${route}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
    const value = await response.json();
    if (!response.ok) throw new Error(value.error);
    return value;
  };
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const saved = await api('/api/records/products', product);
  const historical = {id: 'historic-calendar', productId: product.id, status: 'draft', imageUrl: asset.url, templateRecipe: {version: 2, view: 'front', surfaceId: 'saved-month-07', product: structuredClone(saved)}};
  await app.store.upsert('mockups', historical);
  return {historical, app, product: saved, bytes, asset, requests, api, saveRecord: (collection, value) => api(`/api/records/${collection}`, value)};
}

test('actual Customize component previews the first stored front page without selecting or rewriting a valid calendar', async () => {
  const product = calendar(), before = structuredClone(product);
  const ui = component(product);
  assert.ok(ui.canvas, 'valid absent selection must leave the personalization canvas visible');
  assert.equal(ui.canvas.props.style.aspectRatio, '2480 / 3508');
  assert.equal(ui.button('Preview khách hàng').props.disabled, false);
  const cleanup = ui.effects[3]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.composites.length, 1);
  const layout = product.catalog.layouts.find(item => item.surfaceId === 'saved-month-02');
  assert.deepEqual(ui.composites[0].layers, layersForColor(layout, product.catalog.selectedColorId, product.color));
  assert.equal(ui.composites[0].options.strict, true);
  assert.equal(layout.layers.filter(layer => /^calendar-date-\d+$/.test(layer.id)).length, 29);
  assert.equal(layout.layers.find(layer => layer.id === 'calendar-month-title').text, 'THÁNG 2 · 2028');
  assert.deepEqual(product, before);
  cleanup();
});

test('explicit exact month remains authoritative; invalid explicit IDs and back-only pages block actual publication callbacks', async () => {
  const product = calendar();
  product.catalog.selectedSurfaceId = 'saved-month-07';
  const before = structuredClone(product);
  assert.deepEqual(customizationArtwork(product).layers, layersForColor(product.catalog.layouts.find(item => item.surfaceId === 'saved-month-07'), product.catalog.selectedColorId, product.color));
  assert.deepEqual(product, before);
  for (const id of ['', 'missing-page', 'back-only']) {
    const invalid = structuredClone(product);
    invalid.status = 'synced';
    invalid.catalog.typeSnapshot.surfaces.push({...invalid.catalog.typeSnapshot.surfaces[0], id: 'back-only', views: ['back']});
    invalid.catalog.selectedSurfaceId = id;
    let writes = 0;
    const ui = component(invalid, {saveRecord: async () => {writes++;}, api: async () => {writes++;}});
    assert.equal(ui.canvas, undefined);
    assert.equal(ui.button('Preview khách hàng').props.disabled, true);
    assert.equal(ui.button('Gắn lên Shopify').props.disabled, true);
    await ui.button('Preview khách hàng').props.onClick();
    await ui.button('Gắn lên Shopify').props.onClick();
    assert.equal(writes, 0);
    assert.match(renderToStaticMarkup(ui.tree), /Chọn trang lịch hợp lệ/);
  }
});

test('actual save/preview callback and local API preserve omitted selection, year, user layers, history and print bytes', async t => {
  const f = await fixture(t);
  assert.equal(Object.hasOwn(f.product.catalog, 'selectedSurfaceId'), false, 'valid API import preserves omission');
  const before = structuredClone(f.product);
  const png = await renderPrintArtworkView(f.app.store, {product: before, slots: []}, {}, 'front');
  const explicit = await renderPrintArtworkView(f.app.store, {product: before, slots: []}, {}, 'front', 'saved-month-02');
  assert.deepEqual(png, explicit, 'UI fallback and actual print resolver use the same page');
  const ui = component(f.product, f);
  await ui.button('Preview khách hàng').props.onClick();
  assert.equal(ui.notifications.some(([, options]) => options?.error), false, JSON.stringify(ui.notifications));
  assert.ok(f.requests.includes('/api/customize/publish'), 'actual component dispatched publication');
  assert.equal(ui.values[5].mode, 'local-preview');
  const saved = await f.app.store.get('products', f.product.id);
  assert.deepEqual(saved.catalog, before.catalog);
  assert.equal(saved.catalog.typeSnapshot.calendarYear, 2028);
  assert.deepEqual(await renderPrintArtworkView(f.app.store, {product: saved, slots: []}, {}, 'front'), png);
  assert.deepEqual(await fs.readFile((await f.app.store.assetById(f.asset.id)).path), f.bytes);
  const publications = (await f.app.store.list('customizations')).filter(row => row.kind === 'template');
  assert.equal(publications.length, 1);
  assert.deepEqual(publications[0].template.product.catalog, before.catalog);
  assert.deepEqual(await f.app.store.get('mockups', f.historical.id), f.historical, 'saved historical recipe remains unchanged');
});

test('actual attach callback succeeds with current calendar proof and still fails closed after approved proof is revoked', async t => {
  const f = await fixture(t);
  const product = {...f.product, mockupIds: ['approved']};
  await f.app.store.upsert('products', product);
  await f.app.store.upsert('mockups', {id: 'approved', title: 'Approved calendar proof', createdAt: '2026-10-07T00:00:00.000Z', productId: product.id, status: 'approved', imageUrl: f.asset.url, templateRecipe: {version: 2, templateRevision: 'native-alpha-v4', compositor: MOCKUP_COMPOSITOR, projection: MOCKUP_PROJECTION, view: 'front', surfaceId: 'saved-month-02', product: structuredClone(product)}});
  await f.app.store.upsert('stores', {id: 'shop', name: 'Shop', kind: 'shopify', domain: 'round26.myshopify.com'});
  await f.app.store.setSecret('store', 'shop', 'disposable-shopify-token');
  await f.app.store.upsert('remoteMaps', {id: `shop:${product.id}`, storeId: 'shop', productId: product.id, remoteId: 'gid://shopify/Product/123', status: 'synced', catalogVariantIds: Object.fromEntries(product.catalog.variants.map((variant, index) => [variant.id, `gid://shopify/ProductVariant/${index + 100}`]))});
  const synced = await completeProductSync(f.app.store, product, 'shop');
  await f.app.store.setSecret('settings', 'storefront', JSON.stringify({url: 'https://round26-storefront.example', secret: 'disposable-admin-token-for-local-tests-only'}));
  const originalFetch = globalThis.fetch, external = [], readonly = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    const body = JSON.parse(options?.body || '{}');
    if (url.hostname === 'round26-storefront.example') {
      if (['/api/customize/admin/bridge-capabilities', '/api/customize/admin/import-attempt-capabilities'].includes(url.pathname)) {
        assert.equal(options.method, 'GET');
        assert.equal(options.headers.authorization, 'Bearer disposable-admin-token-for-local-tests-only');
        assert.equal(options.body, undefined);
        return Response.json(url.pathname.endsWith('/import-attempt-capabilities') ? {version: 1, idempotentImport: true} : {version: 2, topArtworkReferences: true});
      }
      external.push(url.pathname);
      if (url.pathname.endsWith('activate-publication')) return Response.json({ok: true, version: 1, shopifyBinding: body.shopifyBinding});
      assert.equal(Object.hasOwn(body.product.catalog, 'selectedSurfaceId'), false);
      return Response.json({token: 'a'.repeat(40), url: `https://${url.hostname}/customize/${'a'.repeat(40)}`, registeredOrigins: body.storefrontOrigins, activationRequired: true, shopifyBinding: body.shopifyBinding});
    }
    if (url.hostname === 'round26.myshopify.com') {
      if (body.query.includes('PodStudioRemoteProduct')) {
        readonly.push(body);
        const mapping = await f.app.store.get('remoteMaps', `shop:${synced.id}`);
        return Response.json({data: {product: {id: mapping.remoteId,
          options: [{name: 'Color'}, {name: synced.catalog.typeSnapshot.sizeLabel}],
          variants: {nodes: synced.catalog.variants.filter(variant => variant.enabled).map(variant => ({
            id: mapping.catalogVariantIds[variant.id], selectedOptions: [{name: 'Color', value: variant.colorName}, {name: synced.catalog.typeSnapshot.sizeLabel, value: variant.sizeName}]
          })), pageInfo: {hasNextPage: false}}
        }}});
      }
      external.push(body.query.includes('PodStudioStorefrontOrigins') ? 'origins' : 'attach');
      return body.query.includes('PodStudioStorefrontOrigins') ? Response.json({data: {shop: {myshopifyDomain: url.hostname, primaryDomain: {url: 'https://round26.example'}}}}) : Response.json({data: {metafieldsSet: {metafields: [{id: 'metafield'}], userErrors: []}}});
    }
    return originalFetch(input, options);
  };
  t.after(() => {globalThis.fetch = originalFetch;});
  const ui = component(synced, f);
  assert.equal(ui.button('Gắn lên Shopify').props.disabled, false);
  await ui.button('Gắn lên Shopify').props.onClick();
  assert.equal(ui.notifications.some(([, options]) => options?.error), false, JSON.stringify(ui.notifications));
  assert.deepEqual(external, ['origins', '/api/customize/admin/import-publish', 'attach', '/api/customize/admin/activate-publication']);
  assert.equal(readonly.length, 2);
  const saved = await f.app.store.get('products', synced.id);
  assert.deepEqual(saved.catalog, synced.catalog);
  const proof = await f.app.store.get('mockups', 'approved');
  await f.api('/api/records/mockups', {...proof, status: 'draft'});
  const stale = component(saved, f);
  await stale.button('Gắn lên Shopify').props.onClick();
  assert.ok(stale.notifications.some(([, options]) => options?.error), 'actual stale attach must surface a proof failure');
  assert.equal(external.length, 4, 'revoked proof blocks all external dispatch');
  assert.equal(readonly.length, 2, 'revoked proof also blocks readonly Shopify dispatch');
});
