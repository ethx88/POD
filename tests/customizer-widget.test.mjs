import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../extensions/pod-customizer/assets/pod-customizer.js', import.meta.url), 'utf8');

const template = {
  slots: [{id: 'name', label: 'Tên của bạn', type: 'text', required: true, maxLength: 24}],
};

function response(ok, data) {
  return {ok, async json() { return data; }};
}

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return {promise, resolve};
}

function createNode(tagName = 'div') {
  const listeners = new Map();
  return {
    tagName: tagName.toUpperCase(),
    children: [],
    dataset: {},
    hidden: false,
    required: false,
    value: '',
    files: [],
    append(...children) { this.children.push(...children); },
    addEventListener(name, listener) { listeners.set(name, listener); },
    dispatch(name, event = {}) { return listeners.get(name)?.(event); },
    reportValidity() { return !this.required || Boolean(this.value); },
  };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error('Widget initialization timed out.');
}

async function createHarness(postSnapshot) {
  let domReady;
  let hidden;
  const inputs = [];
  const calls = [];
  const save = createNode('button');
  const message = createNode('p');
  message.hidden = true;
  const preview = createNode('div');
  preview.hidden = true;
  const previewImage = createNode('img');
  const fields = createNode('div');
  fields.replaceChildren = (...children) => {
    fields.children = children;
    inputs.splice(0, inputs.length, ...children.flatMap(child => child.children.filter(node => node.tagName === 'INPUT')));
  };
  const productForm = createNode('form');
  productForm.querySelector = selector => selector === 'input[name="properties[_pod_customization_token]"]' ? hidden : null;
  productForm.append = element => { hidden = element; };
  const root = createNode('div');
  root.id = 'customizer-product-1';
  root.dataset = {apiEndpoint: 'https://custom.example', publicToken: 'public-template-token'};
  root.querySelector = selector => ({
    '[data-pod-save]': save,
    '[data-pod-message]': message,
    '[data-pod-preview]': preview,
    '[data-pod-preview-image]': previewImage,
    '[data-pod-fields]': fields,
  })[selector] || null;
  root.querySelectorAll = selector => selector === '[data-slot-id]' ? inputs : [];
  root.closest = () => ({querySelector: () => productForm});
  root.scrollIntoView = () => {};
  const document = {
    addEventListener(name, listener) { if (name === 'DOMContentLoaded') domReady = listener; },
    querySelectorAll(selector) { return selector === '[data-pod-customizer]' ? [root] : []; },
    querySelector() { return productForm; },
    createElement(tagName) { return createNode(tagName); },
  };
  const fetch = async (url, init) => {
    calls.push({url, init});
    if (!init) return response(true, template);
    return postSnapshot(url, init);
  };

  vm.runInNewContext(script, {document, fetch, FileReader: class {}});
  domReady();
  await waitFor(() => inputs.length === 1 && save.disabled === false);
  return {calls, hidden: () => hidden, input: inputs[0], message, preview, previewImage, productForm, root, save};
}

test('required invalid customization blocks saving and cart submission', async () => {
  const harness = await createHarness(async () => response(true, {customizationToken: 'should-not-save', previewUrl: 'https://custom.example/stale'}));

  await harness.save.dispatch('click');

  assert.equal(harness.calls.length, 1, 'invalid input must not create a snapshot');
  assert.equal(harness.hidden().value, '');
  let prevented = false;
  let stopped = false;
  harness.productForm.dispatch('submit', {
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.match(harness.message.textContent, /lưu tùy chỉnh trước khi thêm sản phẩm vào giỏ/i);
});

test('failed snapshot save clears a previously issued token', async () => {
  const harness = await createHarness(async () => response(false, {error: 'Snapshot không lưu được'}));
  harness.input.value = 'An';
  harness.hidden().value = 'old-customization-token';

  await harness.save.dispatch('click');

  assert.equal(harness.hidden().value, '');
  assert.equal(harness.preview.hidden, true);
  assert.equal(harness.message.dataset.error, 'true');
  assert.match(harness.message.textContent, /không lưu được/i);
});

test('input changed while saving cannot attach a stale snapshot', async () => {
  const pending = deferred();
  const harness = await createHarness(async () => pending.promise);
  harness.input.value = 'An';

  const saving = harness.save.dispatch('click');
  await waitFor(() => harness.calls.length === 2);
  harness.input.value = 'Bình';
  harness.root.dispatch('input');
  pending.resolve(response(true, {customizationToken: 'stale-token', previewUrl: 'https://custom.example/stale'}));
  await saving;

  assert.equal(harness.hidden().value, '');
  assert.equal(harness.preview.hidden, true);
  assert.equal(harness.previewImage.src, undefined);
  assert.match(harness.message.textContent, /thay đổi trong lúc lưu/i);
});

test('valid snapshot save attaches the exact Shopify private property', async () => {
  const harness = await createHarness(async () => response(true, {
    customizationToken: 'snapshot-token-123',
    previewUrl: 'https://custom.example/c/snapshot-token-123',
  }));
  harness.input.value = 'An';

  await harness.save.dispatch('click');

  assert.equal(harness.hidden().name, 'properties[_pod_customization_token]');
  assert.equal(harness.hidden().type, 'hidden');
  assert.equal(harness.hidden().value, 'snapshot-token-123');
  assert.equal(harness.previewImage.src, 'https://custom.example/c/snapshot-token-123');
  assert.equal(harness.preview.hidden, false);
  const request = JSON.parse(harness.calls[1].init.body);
  assert.deepEqual(request, {
    token: 'public-template-token',
    values: [{slotId: 'name', value: 'An'}],
  });
  let prevented = false;
  harness.productForm.dispatch('submit', {
    preventDefault() { prevented = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(prevented, false);
});
