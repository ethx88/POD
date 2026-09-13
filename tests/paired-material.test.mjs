import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {compilePaired} from '../scripts/material-v3/paired.mjs';

async function fixture(directory, mismatch = false) {
  const side = 16;
  const white = Buffer.alloc(side * side * 4), black = Buffer.alloc(white.length), background = Buffer.alloc(white.length);
  for (let i = 0; i < white.length; i += 4) {
    background.set([180, 170, 160, 255], i);
    white.set([230, 230, 230, 0], i);
    black.set([20, 20, 20, 0], i);
  }
  for (const [pixel, alpha] of [[100, 255], [101, 128]]) {
    white[pixel * 4 + 3] = alpha;
    black[pixel * 4 + 3] = mismatch && pixel === 101 ? 127 : alpha;
  }
  for (const [name, buffer] of [['white', white], ['black', black], ['background', background]]) {
    await sharp(buffer, {raw: {width: side, height: side, channels: 4}}).png().toFile(path.join(directory, `${name}-front.png`));
  }
}

test('registered material preserves native coverage and does not put a white matte in fractional edge pixels', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-optical-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  await fixture(directory);
  const outputDir = path.join(directory, 'output');
  const result = await compilePaired({sourceDir: directory, outputDir});
  assert.equal(result.verification.alphaMismatches, 0);
  assert.ok(result.verification.reconstructionMaxError < 2);
  const red = await sharp(path.join(outputDir, 'preview-red.png')).raw().toBuffer();
  assert.deepEqual([...red.subarray(0, 4)], [180, 170, 160, 255]);
  const full = [...red.subarray(400, 403)];
  assert.ok(Math.abs(full[0] - 162.47) < 2);
  assert.ok(Math.abs(full[1] - 68.59) < 2);
  assert.ok(Math.abs(full[2] - 63.65) < 2);
  const half = [...red.subarray(404, 407)];
  for (let channel = 0; channel < 3; channel++) {
    const expected = full[channel] * 128 / 255 + [180, 170, 160][channel] * 127 / 255;
    assert.ok(Math.abs(half[channel] - expected) < 2, 'An edge must mix with the clean plate, not a white-object beauty');
  }
});

test('registered material rejects a coverage mismatch between white and black render passes', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-optical-invalid-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  await fixture(directory, true);
  await assert.rejects(compilePaired({sourceDir: directory, outputDir: path.join(directory, 'output')}), /coverage differs/);
});
