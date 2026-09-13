import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bilinearPoint,
  getMaskCompatibility,
  getRenderSize,
  isSafeImageSource,
  isRecipeOutdated,
  normalizeQuad,
  quadArea,
  validateQuad
} from '../src/lib/mockup-renderer.ts';

const quad=[{x:.2,y:.1},{x:.8,y:.2},{x:.7,y:.9},{x:.1,y:.8}];

test('bilinear surface mapping keeps all four ordered anchors exact',()=>{
  assert.deepEqual(bilinearPoint(quad,0,0),quad[0]);
  assert.deepEqual(bilinearPoint(quad,1,0),quad[1]);
  assert.deepEqual(bilinearPoint(quad,1,1),quad[2]);
  assert.deepEqual(bilinearPoint(quad,0,1),quad[3]);
  assert.deepEqual(bilinearPoint([{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],.5,.5),{x:.5,y:.5});
});

test('quad validation rejects collapsed and crossed print surfaces',()=>{
  assert.equal(validateQuad(quad),null);
  assert.ok(quadArea(quad)>.4);
  assert.match(validateQuad([{x:.2,y:.2},{x:.8,y:.8},{x:.8,y:.2},{x:.2,y:.8}]),/giao nhau/);
  assert.match(validateQuad([{x:.5,y:.5},{x:.501,y:.5},{x:.501,y:.501},{x:.5,y:.501}]),/quá nhỏ/);
});

test('numeric mapping input is clamped to the photo bounds',()=>{
  assert.deepEqual(normalizeQuad([{x:-2,y:.2},{x:.8,y:7},{x:Infinity,y:.9},{x:.1,y:.8}]),[
    {x:0,y:.2},{x:.8,y:1},{x:0,y:.9},{x:.1,y:.8}
  ]);
});

test('preview and export sizes preserve aspect ratio and cap output',()=>{
  assert.deepEqual(getRenderSize(4000,3000,512),{width:512,height:384});
  assert.deepEqual(getRenderSize(1200,1600,2048),{width:1200,height:1600});
  assert.deepEqual(getRenderSize(6000,4000,9999),{width:2048,height:1365});
  assert.throws(()=>getRenderSize(0,400),/không hợp lệ/);
});

test('occlusion masks disclose incompatible aspect ratios',()=>{
  assert.deepEqual(getMaskCompatibility({width:1200,height:1800},{width:800,height:1200}),{compatible:true,message:''});
  const mismatch=getMaskCompatibility({width:1200,height:1800},{width:1200,height:1200});
  assert.equal(mismatch.compatible,false);
  assert.match(mismatch.message,/kéo theo toàn ảnh/);
});

test('renderer accepts uploaded or same-origin images and rejects remote URLs',()=>{
  assert.equal(isSafeImageSource('/assets/abc'),true);
  assert.equal(isSafeImageSource('data:image/png;base64,AA=='),true);
  assert.equal(isSafeImageSource('blob:http://localhost/id'),true);
  assert.equal(isSafeImageSource('http://localhost/assets/id','http://localhost'),true);
  assert.equal(isSafeImageSource('https://cdn.example.com/image.png','http://localhost'),false);
});

test('saved recipe detects artwork or placement changes without false positives',()=>{
  const snapshot={artworkUrl:'/assets/original',placement:{x:.2,y:.2,width:.6,height:.6,rotation:0}};
  assert.equal(isRecipeOutdated(snapshot,{artworkUrl:'/assets/original',placement:{...snapshot.placement}}),false);
  assert.equal(isRecipeOutdated(snapshot,{artworkUrl:'/assets/new',placement:{...snapshot.placement}}),true);
  assert.equal(isRecipeOutdated(snapshot,{artworkUrl:'/assets/original',placement:{...snapshot.placement,x:.21}}),true);
});
