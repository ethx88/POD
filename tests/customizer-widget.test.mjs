import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../extensions/pod-customizer/assets/pod-customizer.js', import.meta.url), 'utf8');
const standaloneScript = await readFile(new URL('../public/storefront/customize.js', import.meta.url), 'utf8');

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
    style: {},
    attributes: {},
    hidden: false,
    required: false,
    value: '',
    files: [],
    append(...children) { this.children.push(...children); },
    setAttribute(name, value) { this.attributes[name] = value; },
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

async function createHarness(postSnapshot, {twoForms = false} = {}) {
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
  const addButton = createNode('button');
  addButton.type = 'submit';
  addButton.name = 'add';
  addButton.id = 'ProductSubmitButton-template-product';
  const acceleratedCheckout = createNode('div');
  acceleratedCheckout.className = 'shopify-payment-button';
  const acceleratedButton = createNode('button');
  acceleratedCheckout.querySelectorAll = selector => selector === 'button' ? [acceleratedButton] : [];
  const variant = createNode('input');
  variant.value = '123456';
  const productForm = createNode('form');
  productForm.id = 'product-form-template-product';
  addButton.form = productForm;
  productForm.querySelector = selector => {
    if (selector === '[name="id"]') return variant;
    if (selector === 'input[name="properties[_pod_customization_token]"]') return hidden;
    if (selector.includes('name="add"') || selector.includes('ProductSubmitButton')) return addButton;
    return null;
  };
  productForm.querySelectorAll = selector => selector.includes('shopify-payment-button') ? [acceleratedCheckout] : [];
  productForm.append = element => { hidden = element; };
  const installmentForm = createNode('form');
  installmentForm.id = 'product-form-installment-template-product';
  installmentForm.querySelector = () => null;
  installmentForm.querySelectorAll = () => [];
  const forms = twoForms ? [installmentForm, productForm] : [productForm];
  const section = {
    querySelector(selector) {
      if (selector === 'product-form form[action*="/cart/add"]') return productForm;
      if (selector.includes('name="add"') || selector.includes('ProductSubmitButton')) return addButton;
      return selector === 'form[action*="/cart/add"]' ? forms[0] : null;
    },
    querySelectorAll(selector) { return selector === 'form[action*="/cart/add"]' ? forms : []; },
  };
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
  root.closest = selector => selector === 'section' ? section : null;
  root.scrollIntoView = () => {};
  const document = {
    addEventListener(name, listener) { if (name === 'DOMContentLoaded') domReady = listener; },
    querySelector(selector) { return section.querySelector(selector); },
    querySelectorAll(selector) {
      if (selector === '[data-pod-customizer]') return [root];
      return section.querySelectorAll(selector);
    },
    createElement(tagName) { return createNode(tagName); },
  };
  const fetch = async (url, init) => {
    calls.push({url, init});
    if (!init) return response(true, template);
    return postSnapshot(url, init);
  };

  let uuidSequence = 0;
  const crypto = {randomUUID: () => `00000000-0000-4000-8000-${String(++uuidSequence).padStart(12, '0')}`};
  vm.runInNewContext(script, {document, fetch, FileReader: class {}, crypto});
  domReady();
  await waitFor(() => inputs.length === 1 && save.disabled === false);
  return {
    acceleratedButton, acceleratedCheckout, calls, hidden: () => hidden, input: inputs[0], installmentForm,
    message, preview, previewImage, productForm, root, save, variant,
  };
}

async function createStandaloneHarness(postSnapshot) {
  const calls = [];
  const inputs = [];
  const form = createNode('form');
  const button = createNode('button');
  const fields = createNode('div');
  const errorBox = createNode('p');
  errorBox.hidden = true;
  const successBox = createNode('p');
  successBox.hidden = true;
  const preview = createNode('img');
  preview.hidden = true;
  const emptyPreview = createNode('div');
  const productTitle = createNode('h1');
  fields.replaceChildren = (...children) => {
    fields.children = children;
    inputs.splice(0, inputs.length, ...children.flatMap(child => child.children.filter(node => node.tagName === 'INPUT')));
  };
  form.querySelector = selector => selector.startsWith('button') ? button : null;
  form.reportValidity = () => inputs.every(input => input.reportValidity());
  const document = {
    body: {dataset: {publicToken: 'public-template-token'}},
    title: '',
    createElement(tagName) { return createNode(tagName); },
    querySelector(selector) {
      const fixed = {
        '#customize-form': form,
        '#slot-fields': fields,
        '#form-error': errorBox,
        '#success-message': successBox,
        '#preview-image': preview,
        '.empty-preview': emptyPreview,
        '#product-title': productTitle,
      }[selector];
      if (fixed) return fixed;
      if (selector.startsWith('#slot-')) return inputs.find(input => `#${input.id}` === selector) || null;
      return null;
    },
  };
  const fetch = async (url, init) => {
    calls.push({url, init});
    if (!init) return response(true, {...template, title: 'Áo kỷ niệm'});
    return postSnapshot(url, init);
  };
  let uuidSequence = 0;
  const crypto = {randomUUID: () => `10000000-0000-4000-8000-${String(++uuidSequence).padStart(12, '0')}`};

  vm.runInNewContext(standaloneScript, {
    CSS: {escape: value => value}, crypto, document, fetch, FileReader: class {},
  });
  await waitFor(() => inputs.length === 1);
  return {button, calls, emptyPreview, errorBox, form, input: inputs[0], preview, successBox};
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

  await harness.save.dispatch('click');
  const firstAttempt = JSON.parse(harness.calls[1].init.body).attemptId;
  const retryAttempt = JSON.parse(harness.calls[2].init.body).attemptId;
  assert.match(firstAttempt, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.equal(retryAttempt, firstAttempt, 'unchanged input must reuse the idempotency attempt ID');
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
    attemptId: '00000000-0000-4000-8000-000000000001',
    variantId: '123456',
  });
  let prevented = false;
  harness.productForm.dispatch('submit', {
    preventDefault() { prevented = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(prevented, false);

  await harness.save.dispatch('click');
  const nextRequest = JSON.parse(harness.calls[2].init.body);
  assert.equal(nextRequest.attemptId, '00000000-0000-4000-8000-000000000002', 'successful save must start a new attempt');
});

test('Dawn two-form layout binds token and submit guard only to the actual product form', async () => {
  const harness = await createHarness(async () => response(true, {
    customizationToken: 'snapshot-token-actual-form',
    previewUrl: 'https://custom.example/c/snapshot-token-actual-form',
  }), {twoForms: true});

  assert.equal(harness.installmentForm.querySelector('input[name="properties[_pod_customization_token]"]'), null);
  assert.equal(harness.hidden().name, 'properties[_pod_customization_token]');
  let installmentPrevented = false;
  harness.installmentForm.dispatch('submit', {
    preventDefault() { installmentPrevented = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(installmentPrevented, false);

  let productPrevented = false;
  harness.productForm.dispatch('submit', {
    preventDefault() { productPrevented = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(productPrevented, true);
  assert.equal(harness.acceleratedCheckout.hidden, true);
  assert.equal(harness.acceleratedCheckout.attributes['aria-hidden'], 'true');
  assert.equal(harness.acceleratedCheckout.style.display, 'none');
  assert.equal(harness.acceleratedButton.disabled, true);
});

test('standalone preview retains attempt ID after network failure and resets it after success', async () => {
  let postCount = 0;
  const harness = await createStandaloneHarness(async () => {
    postCount += 1;
    if (postCount === 1) throw new Error('Mất kết nối');
    return response(true, {previewUrl: `https://custom.example/c/${postCount}`});
  });
  harness.input.value = 'An';

  await harness.form.dispatch('submit', {preventDefault() {}});
  assert.match(harness.errorBox.textContent, /mất kết nối/i);
  await harness.form.dispatch('submit', {preventDefault() {}});

  const failedAttempt = JSON.parse(harness.calls[1].init.body).attemptId;
  const retryAttempt = JSON.parse(harness.calls[2].init.body).attemptId;
  assert.equal(retryAttempt, failedAttempt);
  assert.equal(harness.preview.src, 'https://custom.example/c/2');
  assert.equal(harness.preview.hidden, false);

  await harness.form.dispatch('submit', {preventDefault() {}});
  const nextAttempt = JSON.parse(harness.calls[3].init.body).attemptId;
  assert.notEqual(nextAttempt, retryAttempt, 'successful preview must reset the attempt ID');
});

test('standalone preview ignores a stale response after input changes', async () => {
  const pending = deferred();
  let postCount = 0;
  const harness = await createStandaloneHarness(async () => {
    postCount += 1;
    if (postCount === 1) return pending.promise;
    return response(true, {previewUrl: 'https://custom.example/c/current'});
  });
  harness.input.value = 'An';

  const saving = harness.form.dispatch('submit', {preventDefault() {}});
  await waitFor(() => harness.calls.length === 2);
  harness.input.value = 'Bình';
  harness.form.dispatch('input');
  pending.resolve(response(true, {previewUrl: 'https://custom.example/c/stale'}));
  await saving;

  assert.equal(harness.preview.hidden, true);
  assert.equal(harness.preview.src, undefined);
  assert.match(harness.errorBox.textContent, /thay đổi trong lúc lưu/i);
  const staleAttempt = JSON.parse(harness.calls[1].init.body).attemptId;

  await harness.form.dispatch('submit', {preventDefault() {}});
  const currentAttempt = JSON.parse(harness.calls[2].init.body).attemptId;
  assert.notEqual(currentAttempt, staleAttempt);
  assert.equal(harness.preview.src, 'https://custom.example/c/current');
  assert.equal(harness.preview.hidden, false);
});


test('widget sends selected Shopify variant and resets attempts when variant changes', async () => {
  const bodies = [];
  const harness = await createHarness(async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return response(false, {error: 'Retry'});
  });
  harness.input.value = 'An';
  await harness.save.dispatch('click');
  await harness.save.dispatch('click');
  assert.equal(bodies[0].variantId, '123456');
  assert.equal(bodies[1].attemptId, bodies[0].attemptId);
  harness.variant.value = '654321';
  await harness.save.dispatch('click');
  assert.equal(bodies[2].variantId, '654321');
  assert.notEqual(bodies[2].attemptId, bodies[0].attemptId);
});

test('widget rejects a saved or in-flight customization after programmatic variant change', async () => {
  const pending = deferred();
  const harness = await createHarness(() => pending.promise);
  harness.input.value = 'An';
  const saving = harness.save.dispatch('click');
  harness.variant.value = '654321';
  pending.resolve(response(true, {customizationToken: 'token', previewUrl: 'https://custom.example/preview'}));
  await saving;
  assert.equal(harness.hidden().value, '');
  assert.equal(harness.preview.hidden, true);
  assert.match(harness.message.textContent, /đã thay đổi/);
});


test('widget submit rejects an approved snapshot after silent variant change', async () => {
  const harness = await createHarness(() => response(true, {customizationToken: 'approved', previewUrl: 'https://custom.example/preview'}));
  harness.input.value = 'An';
  await harness.save.dispatch('click');
  assert.equal(harness.hidden().value, 'approved');
  harness.variant.value = '654321';
  let prevented = false;
  harness.productForm.dispatch('submit', {preventDefault() {prevented = true;}, stopImmediatePropagation() {}});
  assert.equal(prevented, true);
  assert.equal(harness.hidden().value, '');
  assert.equal(harness.preview.hidden, true);
});
