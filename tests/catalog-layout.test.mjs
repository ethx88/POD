import test from 'node:test';
import assert from 'node:assert/strict';
import {constrainSurfacePlacement,getPrintableRect,resizeLayer,resolveLayoutArtwork,resolvePrintSurface} from '../shared/print-layout.mjs';
import {placementCorners} from '../src/editor/geometry.mjs';

test('rotated artwork remains inside safe margins and mug handle gap',()=>{
 const surface={id:'wrap',kind:'wrap',widthMm:220,heightMm:95,safeInsetMm:5,handleGapMm:20};
 const rect=getPrintableRect(surface);
 for(const rotation of [0,30,90,135,270])for(const x of [-1,0,1]) {
  const result=constrainSurfacePlacement({x,y:1,width:.9,height:.9,rotation},surface);
  for(const point of placementCorners(result,220/95)) {
   assert.ok(point.x>=rect.x-1e-6&&point.x<=rect.x+rect.width+1e-6);
   assert.ok(point.y>=rect.y-1e-6&&point.y<=rect.y+rect.height+1e-6);
  }
 }
});
test('size overrides change physical dimensions without mutating common surface',()=>{
 const surface={id:'wrap',widthMm:220,heightMm:95,views:['front','back']};
 const catalog={selectedSizeId:'15oz',typeSnapshot:{surfaces:[surface],sizes:[{id:'15oz',surfaceOverrides:{wrap:{widthMm:250,heightMm:110}}}]}};
 assert.equal(resolvePrintSurface(catalog,'back').widthMm,250);
 assert.equal(surface.widthMm,220);
 assert.equal(resolvePrintSurface(catalog,'top'),undefined);
});
test('color artwork override is explicit and preserves default',()=>{
 const layout={artworkUrl:'dark-ink.png',colorArtworks:{black:'white-ink.png'}};
 assert.equal(resolveLayoutArtwork(layout,'black'),'white-ink.png');
 assert.equal(resolveLayoutArtwork(layout,'cream'),'dark-ink.png');
 assert.equal(layout.artworkUrl,'dark-ink.png');
});

test('a locked corner drag shrinks the layer when the pointer moves inward',()=>{
 const base={x:.2,y:.2,width:.4,height:.2,rotation:0};
 const shrunk=resizeLayer(base,'se',-.1,-.02,true);
 assert.ok(shrunk.width<base.width,'width shrinks with an inward corner drag');
 assert.ok(Math.abs(shrunk.width/shrunk.height-base.width/base.height)<1e-6,'the ratio survives the drag');
 assert.ok(Math.abs(shrunk.x-base.x)<1e-6&&Math.abs(shrunk.y-base.y)<1e-6,'the opposite corner stays put');
 const grown=resizeLayer(base,'se',.1,.02,true);
 assert.ok(grown.width>base.width,'an outward corner drag still grows the layer');
 assert.ok(Math.abs(grown.width/grown.height-base.width/base.height)<1e-6);
});

test('a locked corner drag never falls below the minimum layer size',()=>{
 const base={x:.2,y:.2,width:.4,height:.2,rotation:0};
 const tiny=resizeLayer(base,'se',-.9,-.9,true);
 assert.ok(tiny.width>=.02-1e-9&&tiny.height>=.02-1e-9);
 assert.ok(Math.abs(tiny.width/tiny.height-base.width/base.height)<1e-6);
});

test('a locked edge drag keeps the ratio and the anchored edge',()=>{
 const base={x:.2,y:.2,width:.4,height:.2,rotation:0};
 const wider=resizeLayer(base,'e',.1,0,true);
 assert.ok(Math.abs(wider.width-.5)<1e-6&&Math.abs(wider.height-.25)<1e-6);
 assert.ok(Math.abs(wider.x-base.x)<1e-6,'the west edge stays put');
 assert.ok(Math.abs(wider.y+wider.height/2-(base.y+base.height/2))<1e-6,'the free axis grows around the center');
});
