import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const evidenceRoot = 'artifacts/hard-products/';
const localPath = path => path.startsWith('/') ? path.slice(path.indexOf('artifacts/')) : path;
const checkHash = (path, sha256) => assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), sha256, path);

test('approved hard-product provenance has accessible concrete review evidence', () => {
  const provenance = read('assets/product-sources/hard-products/provenance.json');
  const reports = new Set([provenance.runtimeReviewArtifact]);
  for (const source of provenance.sources) {
    assert.match(source.status, /^approved/);
    checkHash(source.path, source.sha256);
    reports.add(source.reviewArtifact);
  }
  const inspect = value => {
    if (Array.isArray(value)) return value.forEach(inspect);
    if (value && typeof value === 'object') return Object.values(value).forEach(inspect);
    if (typeof value !== 'string') return;
    const path = localPath(value);
    if (/^(artifacts|assets|public)\//.test(path) && !path.includes('{')) {
      assert.ok(existsSync(path), `Missing review evidence: ${path}`);
    }
  };
  for (const report of reports) inspect(read(report));
});

test('published renderer, UI and print exports match the inspected bytes', () => {
  const final = read(`${evidenceRoot}final-review.json`);
  assert.equal(final.inspectedWebps.length, 32);
  assert.equal(final.inspectedUiWebps.length, 24);
  for (const item of [...final.inspectedWebps, ...final.inspectedUiWebps]) checkHash(item.path, item.sha256);
  const exports = read(`${evidenceRoot}ui-artifact-verification.json`);
  assert.equal(exports.pngs.length, 5);
  assert.equal(exports.calendarZips.length, 2);
  for (const item of [...exports.pngs, ...exports.calendarZips]) checkHash(`${evidenceRoot}app-exports/${item.file}`, item.sha256);
  checkHash(localPath(exports.state.file), exports.state.sha256);
  const state = read(localPath(exports.state.file));
  for (const key of ['stores', 'connections', 'orders', 'jobs']) assert.deepEqual(state[key], []);
  assert.ok(state.designs.every(design => design.source.startsWith('sample:')));
});
