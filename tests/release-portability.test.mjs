import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeProvenancePath } from '../scripts/material-v3/cutout.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('material compiler stores source provenance relative to the repository', () => {
  const source = path.join(repoRoot, 'artifacts', 'material-v3', 'source', 'tshirt-front.png');
  assert.equal(normalizeProvenancePath(source), 'artifacts/material-v3/source/tshirt-front.png');
});

test('material compiler rejects source provenance outside the repository', () => {
  const outside = path.resolve(repoRoot, '..', 'external-source.png');
  assert.throws(() => normalizeProvenancePath(outside), /inside the repository/);
});

test('material publisher normalizes every compiled provenance entry before publishing', () => {
  const publisher = fs.readFileSync(path.join(repoRoot, 'scripts/material-v3/publish.mjs'), 'utf8');
  assert.match(publisher, /sourcePath:normalizeProvenancePath\(entry\.sourcePath\)/);
});
