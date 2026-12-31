import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function declaration(name){const out=[];function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name)out.push(n);ts.forEachChild(n,walk);}walk(source);assert.equal(out.length,1,name);return out[0].getText(source);}
function plan(){const text=declaration('effectiveRotation')+'\n'+declaration('rotationChangePlan');const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;return Function(`${js}\nreturn rotationChangePlan;`)();}
test('rotation owns a dedicated range keyed by physical layer source and lock',()=>{
 const properties=declaration('PropertiesPanel');assert.match(properties,/<RotationField label="Góc xoay" key=\{JSON\.stringify\(\[draft\.id, draft\.kind, surface\?\.id \?\? null, catalog\?\.selectedColorId \?\? null, catalog\?\.selectedSizeId \?\? null, layer\.id, draft\.revision \?\? null, layer\.locked\]\)\} rotation=\{layer\.rotation\} onChange=\{onRotate\} \/>/);
 assert.doesNotMatch(properties,/<RangeField label="Góc xoay"/);
});
test('effective rotation no-op includes equivalent signed half turns and invalid values',()=>{
 const p=plan();for(const [old,value] of [[0,0],[180,-180],[180,180],[359,-1],[1,1],[0,NaN],[0,Infinity],[0,181],[0,-181]])assert.equal(p(old,value,false),null);
});
test('each valid keyboard change or first pointer input has history, subsequent gesture input does not',()=>{
 const p=plan();assert.deepEqual(p(0,1,false),{angle:1,withHistory:true});assert.deepEqual(p(1,2,false),{angle:2,withHistory:true});assert.deepEqual(p(2,28,false),{angle:28,withHistory:true});assert.deepEqual(p(28,37,true),{angle:37,withHistory:false});assert.deepEqual(p(37,-1,false),{angle:359,withHistory:true});assert.equal(p(37,37,true),null);
});
test('rotation resets matching pointer session and records only accepted synchronous changes',()=>{
 const field=declaration('RotationField');for(const fragment of ['pointer.current?.id === event.pointerId','onPointerUp={finishPointer}','onPointerCancel={finishPointer}','onLostPointerCapture={finishPointer}','onKeyDown={reset}','onBlur={reset}',"window.addEventListener('pointerup', finishPointer)","window.addEventListener('pointercancel', finishPointer)","window.addEventListener('blur', reset)","window.removeEventListener('pointerup', finishPointer)","window.removeEventListener('pointercancel', finishPointer)","window.removeEventListener('blur', reset)",'if (!onChange(next, plan.withHistory))','latest.current = plan.angle','if (gesture && pointer.current === gesture) gesture.changed = true'])assert.ok(field.includes(fragment),fragment);
 assert.doesNotMatch(field,/startTransition|setPointerCapture/);
 const product=declaration('ProductEditor');for(const fragment of ['if (!selected || selected.locked) return false;','const before = localEditGenerationRef.current;','patchLayer(selected.id, {rotation}, withHistory);','return localEditGenerationRef.current !== before;'])assert.ok(product.includes(fragment),fragment);
});
test('other range fields and existing locked layer patch guard stay unchanged',()=>{
 const s=source.getFullText();assert.match(s,/<RangeField label="Giãn chữ" value=\{layer\.tracking\} min=\{-5\} max=\{40\} onChange=\{\(value\) => onPatch\(\{tracking: value\}, false\)\} \/>/);assert.ok(s.includes('if (!target || (target.locked && !(Object.keys(patch).length === 1 && patch.locked === false))) return;'));
});
