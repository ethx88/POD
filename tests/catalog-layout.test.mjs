import test from 'node:test';
import assert from 'node:assert/strict';
import {constrainSurfacePlacement,getPrintableRect,resolveLayoutArtwork,resolvePrintSurface} from '../shared/print-layout.mjs';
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
