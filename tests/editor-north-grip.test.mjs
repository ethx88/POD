import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('../src/editor/editor.css',import.meta.url),'utf8');
const source=readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8');
function rule(selector){const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');const found=[...css.matchAll(new RegExp(escaped+'\\{([^{}]*)\\}','g'))];assert.equal(found.length,1,selector);return Object.fromEntries(found[0][1].split(';').filter(Boolean).map(d=>[d.slice(0,d.indexOf(':')).trim(),d.slice(d.indexOf(':')+1).trim()]));}
test('decorative rotation stem does not own pointer hits',()=>{
 assert.equal(rule('.pod-layer-rotate::after')['pointer-events'],'none');
});
test('stem visual geometry and direct rotation and north grip geometry remain intact',()=>{
 const stem=rule('.pod-layer-rotate::after');const {'pointer-events':ignored,...visible}=stem;assert.deepEqual(visible,{content:'""',position:'absolute',top:'24px',left:'11px',width:'1px',height:'10px',background:'var(--accent-hover)'});
 const rotate=rule('.pod-layer-rotate');for(const [k,v] of Object.entries({position:'absolute',top:'-34px',left:'calc(50% - 13px)',width:'26px',height:'26px',cursor:'grab','touch-action':'none'}))assert.equal(rotate[k],v);assert.equal(rotate['pointer-events'],undefined);
 const handles=rule('.pod-layer-handle');assert.equal(handles.width,'12px');assert.equal(handles.height,'12px');assert.equal(handles['touch-action'],'none');assert.equal(handles['pointer-events'],undefined);assert.deepEqual(rule('.pod-layer-handle.n'),{top:'-6px',left:'calc(50% - 6px)'});
});
test('actual grip owner and existing direct capture handlers remain unchanged',()=>{
 assert.ok(source.includes('<span key={handle} className={`pod-layer-handle ${handle}`} style={{cursor: HANDLE_CURSOR[handle]}} aria-hidden="true" onPointerDown={(event) => onBegin(event, layer, handle)} />'));
 assert.ok(source.includes('<span className="pod-layer-rotate" aria-hidden="true" onPointerDown={(event) => onBegin(event, layer, \'rotate\')}><RotateCw size={12} /></span>'));
 for(const text of ['if (layer.locked || !stageRef.current) return;','event.preventDefault();','event.stopPropagation();','(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);'])assert.ok(source.includes(text));
});
