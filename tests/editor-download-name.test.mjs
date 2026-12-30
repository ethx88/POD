import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const nodes=source.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='safeFileName');
assert.equal(nodes.length,1);
const code=ts.transpileModule(nodes[0].getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const stem=Function(code+'\nreturn safeFileName;')();
test('Vietnamese canonical forms distinguish accents that previously discarded letters',()=>{
  const rows=[['Áo Đỏ','ao-do'],['Áo Đá','ao-da'],['Đỏ','do'],['Đá','da']];
  for(const [title,expected] of rows)for(const form of [title.normalize('NFC'),title.normalize('NFD')])assert.equal(stem(form),expected);
  assert.notEqual(stem(rows[0][0]),stem(rows[1][0]));
  assert.notEqual(stem(rows[2][0]),stem(rows[3][0]));
});
test('canonical equivalence also preserves identifiable calendar and composed Latin stems',()=>{
  for(const [title,expected] of [['Lịch Tết 2027','lich-tet-2027'],['Café crème','cafe-creme']]){
    assert.equal(stem(title.normalize('NFC')),expected);
    assert.equal(stem(title.normalize('NFD')),expected);
  }
});
test('existing ASCII separators and fallback remain, without compatibility transliteration',()=>{
  const rows=[['Holiday Tote 2027','holiday-tote-2027'],['  Print / A\\B: C? * |  ','print-a-b-c'],['🧵🎨','artwork'],['','artwork'],['   ','artwork'],['日本語','artwork'],['ﬀ','artwork'],[' --- ','artwork']];
  for(const [title,expected] of rows)assert.equal(stem(title),expected);
});
test('240-character titles keep standard surface and calendar suffix budget without truncation',()=>{
  const ascii='A'.repeat(240),vietnamese='Đ'.repeat(240);
  assert.equal(stem(ascii),'a'.repeat(240));
  assert.equal(stem(vietnamese),'d'.repeat(240));
  for(const title of [ascii,vietnamese])for(const suffix of ['-front.png','-month-12.png','-2027.zip']){
    const name=stem(title)+suffix;assert.equal(name.length,240+suffix.length);assert.ok(name.length<=255);
  }
});
