import assert from 'node:assert/strict';
import test from 'node:test';
import {readShopifyCustomizerAttachment} from '../server/shopify.mjs';

const productId = 'gid://shopify/Product/1';
const field = {id: 'gid://shopify/Metafield/1', type: 'json', value: JSON.stringify({endpoint: 'https://customize.example', token: 'fixture-public-token'})};
function fixture(t, response, {changeMapping = false} = {}) {
  const original = globalThis.fetch;
  let dispatched = false;
  const calls = [];
  const storage = {
    get: async () => ({id: 'shop:product', remoteId: changeMapping && dispatched ? 'gid://shopify/Product/2' : productId}),
    getSecret: async () => 'disposable-token',
  };
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    dispatched = true;
    return Response.json({data: response});
  };
  t.after(() => {globalThis.fetch = original;});
  return {calls, lookup: options => readShopifyCustomizerAttachment({id: 'shop', domain: 'fixture.myshopify.com'}, {id: 'product'}, storage, options)};
}

test('attachment recovery reads and normalizes the existing token without a mutation', async t => {
  const f = fixture(t, {product: {id: productId, metafield: field}});
  assert.deepEqual(await f.lookup({expectedRemoteProductId: productId}), {id: field.id, productId, endpoint: 'https://customize.example/', token: 'fixture-public-token'});
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].query, /query PodStudioCustomizerAttachment/);
  assert.deepEqual(f.calls[0].variables, {id: productId});
});

test('attachment recovery distinguishes absent metafield from malformed response', async t => {
  const f = fixture(t, {product: {id: productId, metafield: null}});
  assert.equal(await f.lookup(), null);
});

for (const [label, response, status] of [
  ['missing product', {}, 502],
  ['deleted product', {product: null}, 409],
  ['foreign product', {product: {id: 'gid://shopify/Product/2', metafield: field}}, 409],
  ['missing metafield', {product: {id: productId}}, 502],
  ['invalid JSON', {product: {id: productId, metafield: {...field, value: '{'}}}, 502],
  ['invalid endpoint', {product: {id: productId, metafield: {...field, value: JSON.stringify({endpoint: 'http://customize.example', token: 'fixture'})}}}, 502],
  ['empty token', {product: {id: productId, metafield: {...field, value: JSON.stringify({endpoint: 'https://customize.example', token: ''})}}}, 502],
  ['foreign type', {product: {id: productId, metafield: {...field, type: 'single_line_text_field'}}}, 502],
]) test(`attachment recovery rejects ${label}`, async t => {
  const f = fixture(t, response);
  await assert.rejects(f.lookup(), {status});
});

for (const absent of [false, true]) test(`attachment recovery rejects mapping changes during lookup, absent=${absent}`, async t => {
  const f = fixture(t, {product: {id: productId, metafield: absent ? null : field}}, {changeMapping: true});
  await assert.rejects(f.lookup(), {status: 409});
});
