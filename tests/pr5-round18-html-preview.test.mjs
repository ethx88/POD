import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import sharp from 'sharp';
import {startServer} from '../server/index.mjs';
import {createProductType, createCatalogProduct} from '../shared/catalog.mjs';
import {escapeToHtml, htmlToPlainText, sanitizeRichHtml} from '../shared/html.mjs';

const ast = ts.createSourceFile('ProductEditor.tsx', readFileSync(new URL('../src/editor/ProductEditor.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = [];
function visit(node) {if (ts.isFunctionDeclaration(node) && ['ContentTab', 'productTagsInput'].includes(node.name?.text)) declarations.push(node.getText(ast)); ts.forEachChild(node, visit);}
visit(ast);
const compiled = ts.transpileModule(`${declarations.join('\n')}; return ContentTab;`, {compilerOptions: {jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022}}).outputText;
const bindings = {React: {createElement: (type, props, ...children) => ({type, props: {...props, children}})},
  escapeToHtml, htmlToPlainText, sanitizeRichHtml, RichTextEditor: () => {}, ProductStoreSettings: () => {}, splitList: () => []};
const render = Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
function preview(product) {
  const tree = render({draft: product, onChange: () => {}});
  const sinks = [], editor = [];
  function walk(node) {if (!node || typeof node !== 'object') return; if (node.props?.dangerouslySetInnerHTML) sinks.push(node.props.dangerouslySetInnerHTML.__html); if (node.type === bindings.RichTextEditor) editor.push(node.props.value); node.props?.children?.flat().forEach(walk);}
  walk(tree); assert.equal(sinks.length, 1); assert.deepEqual(editor, sinks); return sinks[0];
}

test('actual ContentTab sanitizes persisted API HTML before preview and editor value without rewriting history', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pod-preview-html-'));
  const app = await startServer({dataDir});
  t.after(async () => {await app.close(); await fs.rm(dataDir, {recursive: true, force: true});});
  const bytes = await sharp({create: {width: 8, height: 8, channels: 4, background: '#123456'}}).png().toBuffer();
  const asset = await app.store.saveAsset({name: 'design.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`});
  const descriptionHtml = '<p onclick="fetch(`/api/records/products`)" style="color:red">Hello <strong>world</strong></p><img src=x onerror="globalThis.pwned=1"><script>globalThis.pwned=2</script><svg onload="globalThis.pwned=3"></svg><a href="javascript:alert(1)" onclick="alert(2)">bad link</a><a href="https://example.com" title="Safe">safe</a>';
  const product = {...createCatalogProduct(createProductType('tshirt', 'html-type'), {id: 'design', title: 'Design', imageUrl: asset.url}, {id: 'html-product'}), descriptionHtml};
  await app.store.upsert('productTypes', product.catalog.typeSnapshot);
  const response = await fetch(`http://127.0.0.1:${app.port}/api/records/products`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(product)});
  assert.equal(response.status, 200, await response.text());
  const persisted = await app.store.get('products', product.id);
  const before = structuredClone(persisted);
  const html = preview(persisted);
  assert.equal(html, '<p>Hello <strong>world</strong></p>bad link<a href="https://example.com" title="Safe" rel="noopener" target="_blank">safe</a>');
  assert.doesNotMatch(html, /onerror|onclick|onload|script|svg|img|javascript:|style=/i);
  assert.deepEqual(await app.store.get('products', product.id), before);
  assert.equal(persisted.descriptionHtml, descriptionHtml);
});

test('ContentTab preserves safe rich formatting and escapes legacy plaintext', () => {
  const safe = '<h2>Title</h2><p><strong>Bold</strong> <em>Italic</em><br>Line</p><ul><li>One</li></ul>';
  assert.equal(preview({title: 'Safe', status: 'draft', tags: [], descriptionHtml: safe}), safe);
  assert.equal(preview({title: 'Legacy', status: 'draft', tags: [], description: '<img src=x onerror=evil()> & text'}), '<p>&lt;img src=x onerror=evil()&gt; &amp; text</p>');
});
