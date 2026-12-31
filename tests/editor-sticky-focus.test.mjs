import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css=readFileSync(new URL('../src/styles.css',import.meta.url),'utf8');
test('normal topbar keeps its sticky position, stack level and 56px height',()=>{
  const topbar=[...css.matchAll(/^\.topbar\{([^}]*)\}/gm)];
  assert.equal(topbar.length,1);
  const values=Object.fromEntries(topbar[0][1].split(';').map(x=>x.split(':')));
  assert.equal(values.position,'sticky');
  assert.equal(values.top,'0');
  assert.equal(values['z-index'],'20');
  assert.equal(values.height,'56px');
});
test('document top scroll padding is scoped to normal editor and leaves 8px breathing room',()=>{
  const rules=[...css.matchAll(/^([^{}\n]+)\{([^{}]*scroll-padding-top[^{}]*)\}/gm)];
  assert.equal(rules.length,1);
  assert.equal(rules[0][1].trim(),'html:has(.app-shell:not(.focus) .main-content.editor-main)');
  assert.equal(rules[0][2].trim(),'scroll-padding-top:64px;');
});
