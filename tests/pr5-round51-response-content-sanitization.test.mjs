import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {startServer} from '../server/index.mjs';

test('merchant content and prompts roundtrip exactly while credentials and provider output remain protected', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round51-content-'));
  let app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const human = 'sk-summer2026 shpat_summer2026';
  const design = {id: 'summer-design', title: human, imageUrl: '/samples/bloom.png', tags: [human], createdAt: '2026-10-08T00:00:00Z'};
  const post = body => fetch(`http://127.0.0.1:${app.port}/api/records/designs`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  let response = await post(design); assert.equal(response.status, 200); const returned = await response.json();
  assert.equal(returned.title, human); assert.deepEqual(returned.tags, [human]);
  response = await post(returned); assert.equal(response.status, 200); assert.deepEqual(await app.store.get('designs', design.id), design);
  const product = createCatalogProduct(createProductType('tshirt', 'summer-type'), design, {id: 'summer-product'});
  product.title = human; product.description = human; product.descriptionHtml = `<p>${human}</p>`; product.tags = [human];
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const saveProduct = body => fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  response = await saveProduct(product); assert.equal(response.status, 200, await response.clone().text()); let savedProduct = await response.json();
  assert.equal(savedProduct.title, human); assert.equal(savedProduct.description, human); assert.equal(savedProduct.descriptionHtml, `<p>${human}</p>`);
  response = await saveProduct(savedProduct); assert.equal(response.status, 200); savedProduct = await response.json();
  const bytes = await sharp({create: {width: 4, height: 4, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'history.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const history = {id: 'history', title: human, productId: product.id, imageUrl: asset.url, status: 'approved', createdAt: design.createdAt};
  await app.store.upsert('mockups', history);
  const backup = {id: 'catalog-v1', products: [product], mockups: [history]}; await app.store.upsert('catalogBackups', backup);
  const output = 'Provider key sk-proj-abcdefgh12345678 shpat_0123456789abcdef';
  const job = {id: 'settled-job', kind: 'chat', status: 'completed', prompt: human, output, error: output, blocks: [{type: 'text', text: output}], progress: output, createdAt: design.createdAt};
  await app.store.upsert('jobs', job);
  await app.store.upsert('connections', {id: 'connection', name: human, provider: 'openai', secret: 'private', token: 'private', nested: {apiKey: 'private', title: human}});
  let state = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json();
  assert.deepEqual(state.designs.find(row => row.id === design.id), design);
  assert.equal(state.connections[0].name, human); assert.deepEqual(state.connections[0].nested, {title: human}); assert.equal(state.connections[0].secret, undefined); assert.equal(state.connections[0].token, undefined);
  const visibleJob = state.jobs.find(row => row.id === job.id); assert.equal(visibleJob.prompt, human); assert.equal(visibleJob.output, 'Provider key [redacted] [redacted]'); assert.equal(visibleJob.blocks[0].text, visibleJob.output); assert.equal(visibleJob.progress, visibleJob.output); assert.equal(visibleJob.error, visibleJob.output);
  const stream = await (await fetch(`http://127.0.0.1:${app.port}/api/ai/stream/${job.id}`)).text();
  const event = JSON.parse(stream.split('\n').find(line => line.startsWith('data: ')).slice(6)); assert.equal(event.job.prompt, human); assert.equal(event.job.output, visibleJob.output);
  assert.deepEqual(await app.store.get('jobs', job.id), job);
  await app.close(); app = await startServer({dataDir});
  state = await (await fetch(`http://127.0.0.1:${app.port}/api/state`)).json(); assert.deepEqual(state.designs.find(row => row.id === design.id), design); assert.deepEqual(await app.store.get('jobs', job.id), job);
  assert.deepEqual(await app.store.get('products', product.id), savedProduct); assert.deepEqual(await app.store.get('mockups', history.id), history); assert.deepEqual(await app.store.get('catalogBackups', backup.id), backup); assert.deepEqual(await fs.readFile(asset.path), bytes);
});

test('actual AI streaming and connection errors mask provider keys without changing submitted prompts or names', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round51-provider-'));
  let app = await startServer({dataDir}); const nativeFetch = globalThis.fetch;
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const human = 'sk-summer2026 shpat_summer2026', output = 'sk-proj-abcdefgh12345678';
  const call = (url, body) => nativeFetch(`http://127.0.0.1:${app.port}${url}`, body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const connection = {id: 'streaming', name: human, provider: 'claude-acp', command: process.execPath, args: ['--input-type=module', '-e', `process.env.FAKE_ACP_SCRIPT=${JSON.stringify(JSON.stringify([['agent_thought_chunk', output], ['tool_call', output], ['agent_message_chunk', output]]))};process.env.FAKE_ACP_DELAY='30';await import(${JSON.stringify(new URL('./fixtures/fake-acp-agent.mjs',import.meta.url).href)});`]};
  assert.equal((await call('/api/records/connections', connection)).status, 200);
  const run = await call('/api/ai/run', {connectionId: connection.id, kind: 'chat', prompt: human}); assert.equal(run.status, 202); const job = await run.json(); assert.equal(job.prompt, human);
  const stream = await (await call(`/api/ai/stream/${job.id}`)).text(); assert.equal(stream.includes(output), false);
  const events = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))); const done = events.find(event => event.type === 'done'); assert.ok(done); assert.equal(done.job.prompt, human); assert.equal(done.job.output, '[redacted]');
  assert.equal((await app.store.get('jobs', job.id)).output, output);
  const secret = 'fixture-secret'; assert.equal((await call('/api/records/connections', {id: 'failed-provider', name: human, provider: 'openai', secret})).status, 200);
  globalThis.fetch = async (url, options) => {if (String(url) === 'https://api.openai.com/v1/models') {assert.equal(options.headers.authorization, `Bearer ${secret}`); return new Response(JSON.stringify({error: {message: `Invalid key ${output}`}}), {status: 401});} return nativeFetch(url, options);};
  const failure = await call('/api/connections/test/failed-provider', {}); assert.equal(failure.status, 502); assert.deepEqual(await failure.json(), {error: 'Invalid key [redacted]'});
  const edited = await call('/api/records/connections', {id: 'failed-provider', name: human}); assert.equal(edited.status, 200); const editedRecord = await edited.json(); assert.equal(editedRecord.error, 'Invalid key [redacted]'); assert.equal(editedRecord.name, human);
  const state = await (await call('/api/state')).json(); const failed = state.connections.find(row => row.id === 'failed-provider'); assert.equal(failed.name, human); assert.equal(failed.error, 'Invalid key [redacted]'); assert.equal(failed.secret, undefined); assert.equal(await app.store.getSecret('connection', failed.id, 'openai'), secret); assert.equal((await app.store.get('connections', failed.id)).error, `Invalid key ${output}`);
  await app.close(); app = await startServer({dataDir}); const restarted = await (await call('/api/state')).json(); const recovered = restarted.connections.find(row => row.id === failed.id); assert.equal(recovered.name, human); assert.equal(recovered.error, 'Invalid key [redacted]'); assert.equal((await app.store.get('connections', failed.id)).error, `Invalid key ${output}`);
});

test('Shopify test output and persisted credential errors stay protected through metadata edits and restart', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'round51-shopify-'));
  const encrypt = value => Buffer.from(value).map(byte => byte ^ 73), decrypt = value => Buffer.from(value).map(byte => byte ^ 73).toString('utf8');
  let app = await startServer({dataDir, encrypt, decrypt}); const nativeFetch = globalThis.fetch;
  t.after(async () => {globalThis.fetch = nativeFetch; await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const human = 'sk-summer2026 shpat_summer2026', key = 'shpat_0123456789abcdef', secret = 'private-fixture-secret';
  const call = (url, body) => nativeFetch(`http://127.0.0.1:${app.port}${url}`, body === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  assert.equal((await call('/api/records/stores', {id: 'shop', name: human, domain: 'round51.myshopify.com', secret})).status, 200);
  let successful = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://round51.myshopify.com/')) {
      assert.equal(options.headers['x-shopify-access-token'], secret);
      return new Response(JSON.stringify(successful ? {data: {shop: {id: 'gid://shopify/Shop/1', name: key, myshopifyDomain: 'round51.myshopify.com'}}} : {errors: [{message: `Invalid key ${key}`}]}), {status: 200});
    }
    return nativeFetch(url, options);
  };
  let response = await call('/api/stores/test/shop', {}); assert.equal(response.status, 502); assert.equal((await response.json()).error.includes(key), false);
  response = await call('/api/records/stores', {id: 'shop', name: human}); assert.equal(response.status, 200); const edited = await response.json(); assert.equal(edited.name, human); assert.equal(edited.error.includes(key), false);
  await app.close(); app = await startServer({dataDir, encrypt, decrypt});
  const state = await (await call('/api/state')).json(); assert.equal(state.stores[0].name, human); assert.equal(state.stores[0].error.includes(key), false); assert.equal((await app.store.get('stores', 'shop')).error.includes(key), true); assert.equal(await app.store.getSecret('store', 'shop'), secret);
  successful = true; response = await call('/api/stores/test/shop', {}); assert.equal(response.status, 200); assert.deepEqual((await response.json()).shop, {name: '[redacted]', domain: 'round51.myshopify.com'});
  assert.equal((await app.store.get('stores', 'shop')).name, human);
});
