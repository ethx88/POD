import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {createCatalogProduct, createProductType} from '../shared/catalog.mjs';
import {createStorefrontHandler} from '../server/storefront.mjs';

const script = await readFile(new URL('../public/storefront/customize.js', import.meta.url), 'utf8');
const variants = [{id: '101', colorName: 'Trắng', sizeName: 'S'}, {id: '102', colorName: 'Đen', sizeName: 'L'}];
const response = (ok, data) => ({ok, async json() {return data;}});
function node(tag = 'div') {
  const events = new Map();
  return {tagName: tag.toUpperCase(), children: [], value: '', hidden: false, required: false, files: [],
    append(...children) {this.children.push(...children);},
    addEventListener(name, callback) {events.set(name, callback);},
    dispatch(name, event = {}) {return events.get(name)?.(event);},
    reportValidity() {return !this.required || Boolean(this.value);},
  };
}
async function harness(metadata, post = async () => response(true, {previewUrl: '/preview'})) {
  const form = node('form'), fields = node(), button = node('button'), preview = node('img');
  preview.hidden = true;
  const error = node(), success = node(), empty = node();
  error.hidden = success.hidden = true;
  const calls = [], controls = [];
  fields.replaceChildren = (...children) => {
    fields.children = children;
    controls.splice(0, controls.length, ...children.flatMap(child => child.children.filter(item => ['INPUT', 'SELECT'].includes(item.tagName))));
  };
  form.querySelector = () => button;
  form.reportValidity = () => controls.every(control => control.reportValidity());
  const document = {body: {dataset: {publicToken: 'published-token'}}, createElement: node,
    querySelector(selector) {
      const fixed = {'#customize-form': form, '#slot-fields': fields, '#form-error': error, '#success-message': success,
        '#preview-image': preview, '.empty-preview': empty, '#product-title': node('h1')};
      return fixed[selector] || controls.find(control => `#${control.id}` === selector);
    },
  };
  let sequence = 0;
  vm.runInNewContext(script, {document, CSS: {escape: value => value}, FileReader: class {},
    crypto: {randomUUID: () => `10000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`},
    fetch: async (url, init) => {
      if (!init) return response(true, {title: 'Design', slots: [{id: 'name', type: 'text', label: 'Name', required: true, maxLength: 20}], ...metadata});
      calls.push(JSON.parse(init.body));
      return post(calls.at(-1));
    },
  });
  for (let index = 0; index < 20 && !controls.some(control => control.tagName === 'INPUT'); index++) await new Promise(resolve => setImmediate(resolve));
  const input = controls.find(control => control.tagName === 'INPUT');
  assert.ok(input, 'actual standalone script finished loading');
  input.value = 'An';
  return {form, fields, calls, preview, error, success, empty, variant: controls.find(control => control.tagName === 'SELECT'),
    submit: () => form.dispatch('submit', {preventDefault() {}})};
}

test('standalone submits the only bound variant and visibly names its selected color and size', async () => {
  const ui = await harness({variants: [variants[0]]});
  assert.equal(ui.variant.value, '101');
  assert.equal(ui.variant.children[1].textContent, 'Trắng · S');
  assert.equal(ui.fields.children[0].children[0].textContent, 'Màu và kích cỡ sản phẩm *');
  await ui.submit();
  assert.equal(ui.calls[0].variantId, '101');
  assert.equal(ui.preview.hidden, false);
});

test('standalone bound multi-variant selection uses published default and changes the attempt before retry', async () => {
  const ui = await harness({variants, selectedVariantId: '102'}, async () => response(false, {error: 'Retry'}));
  assert.equal(ui.variant.value, '102');
  await ui.submit();
  await ui.submit();
  assert.equal(ui.calls[1].attemptId, ui.calls[0].attemptId);
  ui.variant.value = '101';
  await ui.submit();
  assert.equal(ui.calls[2].variantId, '101');
  assert.notEqual(ui.calls[2].attemptId, ui.calls[0].attemptId);
});

test('standalone multi-variant template without a valid default requires an explicit valid choice', async () => {
  const ui = await harness({variants, selectedVariantId: 'foreign'});
  assert.equal(ui.variant.value, '');
  await ui.submit();
  assert.equal(ui.calls.length, 0);
  ui.variant.value = 'foreign';
  await ui.submit();
  assert.equal(ui.calls.length, 0);
  ui.variant.value = '102';
  await ui.submit();
  assert.equal(ui.calls[0].variantId, '102');
});

test('standalone preserves unbound requests without adding a variant selector or identity', async () => {
  const ui = await harness({});
  assert.equal(ui.variant, undefined);
  await ui.submit();
  assert.equal(Object.hasOwn(ui.calls[0], 'variantId'), false);
  assert.equal(ui.calls[0].values[0].value, 'An');
});

test('standalone variant change invalidates saved preview and ignores an in-flight response', async () => {
  let release;
  const pending = new Promise(resolve => {release = resolve;});
  const ui = await harness({variants, selectedVariantId: '101'}, () => pending);
  const saving = ui.submit();
  ui.variant.value = '102';
  release(response(true, {previewUrl: '/stale-preview'}));
  await saving;
  assert.equal(ui.preview.hidden, true);
  assert.equal(ui.success.hidden, true);
  assert.match(ui.error.textContent, /đã thay đổi/);
  const approved = await harness({variants, selectedVariantId: '101'});
  await approved.submit();
  assert.equal(approved.success.hidden, false);
  approved.variant.value = '102';
  approved.variant.dispatch('change');
  assert.equal(approved.preview.hidden, true);
  assert.equal(approved.empty.hidden, false);
  assert.equal(approved.success.hidden, true);
});

test('public template exposes only enabled mapped variant choices and selected identity, with no private mapping', async t => {
  const type = createProductType('tshirt', 'metadata-type', 'Metadata');
  const product = createCatalogProduct(type, {id: 'metadata-design', title: 'Design', imageUrl: ''}, {id: 'metadata-product'});
  const selected = product.catalog.variants.find(item => item.colorId === product.catalog.selectedColorId && item.sizeId === product.catalog.selectedSizeId);
  const disabled = product.catalog.variants.find(item => item.id !== selected.id);
  disabled.enabled = false;
  const token = 'T'.repeat(43);
  const template = {version: 'v1', product, slots: [], shopifyVariants: {'101': selected.id, '102': disabled.id, '103': 'foreign-local-id'}};
  const store = {async get(collection, id) {return collection === 'customizations' && id === 'template' ? {id: 'template', kind: 'template', template} : null;},
    async getSecret(scope, key) {return scope === 'storefront-publish' && key === crypto.createHash('sha256').update(token).digest('hex') ? 'template' : null;}};
  const handler = createStorefrontHandler({store});
  const server = http.createServer(async (req, res) => {if (!await handler(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = () => fetch(`http://127.0.0.1:${server.address().port}/api/customize/template/${token}`).then(response => response.json());
  const data = await get();
  assert.deepEqual(data.variants, [{id: '101', colorName: selected.colorName, sizeName: selected.sizeName}]);
  assert.equal(data.selectedVariantId, '101');
  assert.equal(Object.hasOwn(data, 'shopifyVariants'), false);
  assert.equal(Object.hasOwn(data.product, 'catalog'), false);
  assert.doesNotMatch(JSON.stringify(data), /foreign-local-id|metadata-type|metadata-product/);
  delete template.shopifyVariants;
  const unbound = await get();
  assert.equal(Object.hasOwn(unbound, 'variants'), false);
  assert.equal(Object.hasOwn(unbound, 'selectedVariantId'), false);
});
