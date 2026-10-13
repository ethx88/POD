import assert from 'node:assert/strict';
import test from 'node:test';

import { handleAssetRequest } from '../src/storage-assets.ts';

const ASSET_ID = '11111111-1111-4111-8111-111111111111';

function uploadRequest() {
  return new Request(`http://pod.storage/assets/${ASSET_ID}`, {
    method: 'PUT',
    headers: {
      'content-type': 'image/png',
      'x-asset-name': Buffer.from('preview.png').toString('base64url'),
    },
    body: new Uint8Array([1, 2, 3]),
    duplex: 'half',
  });
}

test('duplicate asset id returns 409 without touching the valid R2 object', async () => {
  let putCalls = 0;
  let deleteCalls = 0;
  let insertCalls = 0;
  const bindings = {
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async first() { return sql.startsWith('SELECT 1') ? { 1: 1 } : null; },
              async run() { insertCalls += 1; },
            };
          },
        };
      },
    },
    ASSETS: {
      async put() { putCalls += 1; },
      async delete() { deleteCalls += 1; },
    },
  };

  const response = await handleAssetRequest(uploadRequest(), bindings, ASSET_ID);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'Asset already exists' });
  assert.equal(putCalls, 0);
  assert.equal(deleteCalls, 0);
  assert.equal(insertCalls, 0);
});

test('conditional R2 conflict returns 409 without deleting the winning object', async () => {
  let deleteCalls = 0;
  let insertCalls = 0;
  const bindings = {
    DB: {
      prepare() {
        return {
          bind() {
            return {
              async first() { return null; },
              async run() { insertCalls += 1; },
            };
          },
        };
      },
    },
    ASSETS: {
      async put(key, bytes, options) {
        assert.equal(key, `assets/${ASSET_ID}`);
        assert.deepEqual([...bytes], [1, 2, 3]);
        assert.deepEqual(options.onlyIf, { etagDoesNotMatch: '*' });
        return null;
      },
      async delete() { deleteCalls += 1; },
    },
  };

  const response = await handleAssetRequest(uploadRequest(), bindings, ASSET_ID);
  assert.equal(response.status, 409);
  assert.equal(deleteCalls, 0);
  assert.equal(insertCalls, 0);
});
