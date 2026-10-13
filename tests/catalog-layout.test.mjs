import test from 'node:test';
import assert from 'node:assert/strict';
import {constrainSurfacePlacement,fitLayer,fitResizedLayer,getPrintableRect,layerDrawsInk,layersForColor,layoutDrawsInk,resizeLayer,resolveLayoutArtwork,resolvePrintSurface,visualLayers} from '../shared/print-layout.mjs';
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

// The handles ride the rotated box, so the pointer delta has to be read in the frame of the layer.
test('a drag on a rotated layer follows the rotated handle instead of the stage axes',()=>{
 const base={x:.3,y:.3,width:.2,height:.2,rotation:90};
 // At a quarter turn the visual south east handle sits to the left and below, so pulling outward means dx<0.
 const grown=resizeLayer(base,'se',-.05,.05,false);
 assert.ok(Math.abs(grown.width-.25)<1e-6&&Math.abs(grown.height-.25)<1e-6,'the box grows by the rotated delta');
 const corner=(layer)=>{
  const rad=layer.rotation*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad);
  const cx=layer.x+layer.width/2,cy=layer.y+layer.height/2;
  return [cx-layer.width/2*cos+layer.height/2*sin,cy-layer.width/2*sin-layer.height/2*cos];
 };
 const [ax,ay]=corner(base),[bx,by]=corner(grown);
 assert.ok(Math.abs(ax-bx)<1e-6&&Math.abs(ay-by)<1e-6,'the opposite corner stays put on the stage');
});

test('a locked corner drag on a rotated layer grows instead of shrinking',()=>{
 const base={x:.3,y:.3,width:.2,height:.2,rotation:90};
 const grown=resizeLayer(base,'se',-.05,.05,true);
 assert.ok(grown.width>base.width&&grown.height>base.height,'an outward drag grows the rotated box');
 assert.ok(Math.abs(grown.width/grown.height-base.width/base.height)<1e-6,'the ratio survives the drag');
});

// The box is normalized against the print zone but rotates in zone pixels, so a non square zone has to scale
// the pointer delta and the box around every rotation.
test('a drag on a rotated layer accounts for the aspect of the print zone',()=>{
 const aspect=2;
 const base={x:.3,y:.3,width:.2,height:.2,rotation:90};
 const grown=resizeLayer(base,'se',-.05,.1,false,aspect);
 assert.ok(Math.abs(grown.width-.25)<1e-6&&Math.abs(grown.height-.3)<1e-6,'each axis grows by the rotated pixel delta');
 // The anchored corner is the north west one of the unrotated box, measured in zone pixels.
 const corner=(layer)=>{
  const rad=layer.rotation*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad);
  const cx=(layer.x+layer.width/2)*aspect,cy=layer.y+layer.height/2;
  const hx=layer.width*aspect/2,hy=layer.height/2;
  return [cx-hx*cos+hy*sin,cy-hx*sin-hy*cos];
 };
 const [ax,ay]=corner(base),[bx,by]=corner(grown);
 assert.ok(Math.abs(ax-bx)<1e-6&&Math.abs(ay-by)<1e-6,'the opposite corner stays put on the stage');
});

test('a locked corner drag keeps the visible ratio on a wide print zone',()=>{
 const aspect=220/95;
 const base={x:.2,y:.2,width:.3,height:.6,rotation:45};
 const grown=resizeLayer(base,'se',.04,.04,true,aspect);
 assert.ok(grown.width>base.width&&grown.height>base.height,'an outward drag grows the rotated box');
 assert.ok(Math.abs(grown.width/grown.height-base.width/base.height)<1e-9,'a uniform scale keeps both ratios');
});

const resizeCorner=(layer,sx,sy,aspect)=>{
 const rad=layer.rotation*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad);
 const px=sx*layer.width*aspect/2,py=sy*layer.height/2;
 return {x:layer.x+layer.width/2+(px*cos-py*sin)/aspect,y:layer.y+layer.height/2+px*sin+py*cos};
};

test('a locked corner drag past the print zone keeps the ratio and the corner the pointer is not holding',()=>{
 for(const aspect of [1,220/95]) {
  const base={x:.3,y:.3,width:.3,height:.2,rotation:45};
  const anchor=resizeCorner(base,-1,-1,aspect);
  const fitted=fitResizedLayer(resizeLayer(base,'se',.3,.3,true,aspect),base,'se',aspect,true);
  const moved=resizeCorner(fitted,-1,-1,aspect);
  assert.ok(Math.abs(moved.x-anchor.x)<1e-3&&Math.abs(moved.y-anchor.y)<1e-3,'the corner opposite the handle stays under the pointer it started at');
  assert.ok(Math.abs(fitted.width/fitted.height-base.width/base.height)<1e-6,'the locked ratio survives the boundary');
  for(const point of placementCorners(fitted,aspect)) {
   assert.ok(point.x>=-1e-3&&point.x<=1+1e-3,'a corner stays inside the zone across its width');
   assert.ok(point.y>=-1e-3&&point.y<=1+1e-3,'a corner stays inside the zone across its height');
  }
 }
});

test('a resize that stays inside the print zone is left exactly where it was dragged',()=>{
 const base={x:.3,y:.3,width:.2,height:.2,rotation:30};
 const grown=resizeLayer(base,'se',.05,.05,true,1);
 assert.deepEqual(fitResizedLayer(grown,base,'se',1,true),fitLayer(grown,1),'a resize with room to spare goes through the plain clamp');
 const dragged={...base,x:.9,y:.9};
 assert.deepEqual(fitResizedLayer(dragged,base,'move',1).width,base.width,'a move keeps its size and slides back in');
});

test('an unlocked resize past the print zone caps the axis the pointer holds and leaves the other one',()=>{
 const base={x:.2,y:.2,width:.6,height:.6,rotation:0};
 for(const [mode,dx,dy,width,height] of [['e',.5,0,.8,.6],['w',-.5,0,.8,.6],['s',0,.5,.6,.8],['n',0,-.5,.6,.8],['se',.5,.02,.8,.62],['se',.02,.5,.62,.8]]) {
  const fitted=fitResizedLayer(resizeLayer(base,mode,dx,dy,false,1),base,mode,1,false);
  assert.equal(fitted.width,width,`dragging ${mode} caps the width at the zone`);
  assert.equal(fitted.height,height,`dragging ${mode} leaves the height the pointer did not stretch`);
 }
});

test('an unlocked resize of a rotated layer keeps the axis the handle does not hold',()=>{
 for(const aspect of [1,220/95])for(const rotation of [0,17,45,89.9,255]) {
  const base={x:.25,y:.3,width:.3,height:.2,rotation};
  for(const point of placementCorners(base,aspect))assert.ok(point.x>=0&&point.x<=1&&point.y>=0&&point.y<=1,'the layer the drag starts from is one the stage can hold');
  for(const mode of ['n','s','e','w','ne','nw','se','sw'])for(const delta of [-.4,.4]) {
   const raw=resizeLayer(base,mode,delta,delta,false,aspect);
   const fitted=fitResizedLayer(raw,base,mode,aspect,false);
   const holdsWidth=mode.includes('w')||mode.includes('e'),holdsHeight=mode.includes('n')||mode.includes('s');
   if(!holdsWidth)assert.ok(fitted.width>=raw.width-2e-3,`dragging ${mode} at ${rotation} degrees keeps the width`);
   if(!holdsHeight)assert.ok(fitted.height>=raw.height-2e-3,`dragging ${mode} at ${rotation} degrees keeps the height`);
   for(const point of placementCorners(fitted,aspect)) {
    assert.ok(point.x>=-2e-3&&point.x<=1+2e-3,`a corner stays inside the zone across its width at ${rotation} degrees`);
    assert.ok(point.y>=-2e-3&&point.y<=1+2e-3,`a corner stays inside the zone across its height at ${rotation} degrees`);
   }
  }
 }
});

test('an unlocked resize of a layer the rounding left a hair outside the zone keeps the free axis',()=>{
 for(const aspect of [1,220/95])for(const rotation of [10,45,73]) {
  // fitLayer writes every coordinate on a step of 1e-4, so a layer it pushed against the border of the print zone
  // comes back reaching a few millionths past it. A drag has to read that leftover as the border, not as a box
  // hanging out of the zone, or the fit falls back to the one scale and shrinks the axis the pointer never held.
  const base=fitLayer({x:.0535,y:.0723,width:.893,height:.6945,rotation},aspect);
  for(const mode of ['n','s','e','w']) {
   const raw=resizeLayer(base,mode,.5,.5,false,aspect);
   const fitted=fitResizedLayer(raw,base,mode,aspect,false);
   const holdsWidth=mode==='e'||mode==='w';
   // The drag runs past the border, so the axis the handle holds caps at the length the layer already had, and the
   // other one comes back whole apart from the step fitLayer rounds to.
   const free=holdsWidth?fitted.height:fitted.width,freeRaw=holdsWidth?raw.height:raw.width;
   assert.ok(free>=freeRaw-1.5e-4,`dragging ${mode} at ${rotation} degrees leaves the axis it does not hold: ${free} vs ${freeRaw}`);
   for(const point of placementCorners(fitted,aspect)) {
    assert.ok(point.x>=-1.5e-4&&point.x<=1+1.5e-4,`a corner stays inside the zone across its width at ${rotation} degrees`);
    assert.ok(point.y>=-1.5e-4&&point.y<=1+1.5e-4,`a corner stays inside the zone across its height at ${rotation} degrees`);
   }
  }
 }
});

test('an unlocked resize reads the border of an edge the drag never moves at its own last bits',()=>{
 // The side that decides how far a box hangs out is often the one the dragged axis does not move, and its reach is
 // rebuilt around a new centre on every round of the bisection, so it wanders by a few machine epsilon. A fit that
 // compares those two overflows exactly reads the wander as a box growing out of the zone, rejects every candidate
 // and lands on the minimum: only some pointer deltas hit it, so the layer collapses on one drag and survives the
 // next.
 const aspect=220/95;
 const base=fitLayer({x:.6385,y:.1141,width:.3047,height:.7717,rotation:25.4294},aspect);
 // Only a scattering of pointer deltas lands on the wander, so the sweep walks the drag in steps of a thousandth.
 for(let step=1;step<=2000;step+=1) {
  const delta=step/1000;
  const raw=resizeLayer(base,'e',delta,0,false,aspect);
  const fitted=fitResizedLayer(raw,base,'e',aspect,false);
  assert.ok(fitted.height>=base.height-1.5e-4,
   `an east drag of ${delta} leaves the height the pointer never held: ${fitted.height} vs ${base.height}`);
  for(const point of placementCorners(fitted,aspect)) {
   assert.ok(point.x>=-1.5e-4&&point.x<=1+1.5e-4,`a corner stays inside the zone across its width at ${delta}`);
   assert.ok(point.y>=-1.5e-4&&point.y<=1+1.5e-4,`a corner stays inside the zone across its height at ${delta}`);
  }
 }
});

test('an unlocked resize of a layer already at the minimum size keeps the axis the pointer never holds',()=>{
 // The one scale a locked drag fits by carries both dimensions, so it floors at the point where the shorter one
 // reaches the minimum. A layer whose untouched dimension is already there floors that scale at 1, and a fit that
 // reads the floor before the per-axis pass hands the box to the clamp instead: it comes back shrunk on both axes
 // and under the very minimum the floor was there to defend.
 for(const [aspect,rotation] of [[220/95,80],[1,12],[400/533.328125,214.5]]) {
  const base={x:.2,y:.3338,width:.3,height:.02,rotation};
  for(const mode of ['e','w']) {
   const raw=resizeLayer(base,mode,mode==='e'?.9:-.9,0,false,aspect);
   const fitted=fitResizedLayer(raw,base,mode,aspect,false);
   assert.ok(fitted.height>=.02-1e-9,
    `dragging ${mode} at ${rotation} degrees keeps the minimum height: ${fitted.height}`);
   assert.ok(fitted.height>=base.height-1.5e-4,
    `dragging ${mode} at ${rotation} degrees leaves the height alone: ${fitted.height} vs ${base.height}`);
  }
 }
});

test('a locked resize of a thin layer keeps its ratio when the fit reaches the minimum size',()=>{
 for(const [aspect,mode,rotation] of [[1,'ne',5],[1,'se',89.9],[220/95,'nw',70]]) {
  const base={x:.02,y:.4,width:.96,height:.02,rotation};
  const fitted=fitResizedLayer(resizeLayer(base,mode,.3,.3,true,aspect),base,mode,aspect,true);
  const ratio=fitted.width/fitted.height;
  assert.ok(Math.abs(ratio/(base.width/base.height)-1)<.01,`a thin box keeps its ratio at ${rotation} degrees, got ${ratio}`);
 }
});

test('a color artwork override replaces the source of the base image layer only',()=>{
 const layout={surfaceId:'front',artworkUrl:'/assets/base',colorArtworks:{red:'/assets/red'},layers:[
  {id:'text-1',type:'text',text:'Slow morning'},
  {id:'image-1',type:'image',src:'/assets/base'},
  {id:'image-2',type:'image',src:'/assets/badge'}
 ]};
 assert.deepEqual(layersForColor(layout,'red').map(layer=>layer.src),[undefined,'/assets/red','/assets/badge']);
 assert.equal(layersForColor(layout,'blue')[1].src,'/assets/base','a color without an override keeps the base source');
 assert.equal(layersForColor({...layout,colorArtworks:{red:'/assets/base'}},'red')[1].src,'/assets/base');
 assert.deepEqual(layersForColor(undefined,'red'),[]);
});

test('a blank color artwork override clears the base image layer of that color',()=>{
 const layout={surfaceId:'front',artworkUrl:'/assets/base',colorArtworks:{red:''},layers:[
  {id:'image-1',type:'image',src:'/assets/base'},
  {id:'text-1',type:'text',text:'Slow morning'}
 ]};
 assert.equal(layersForColor(layout,'red')[0].src,'','a blank override prints the color without the base image');
 assert.equal(resolveLayoutArtwork(layout,'red'),'','the layers follow the artwork the layout resolves');
 assert.equal(layersForColor(layout,'blue')[0].src,'/assets/base','a missing entry keeps the artwork of the layout');
});

test('only a layer the compositor draws counts as ink',()=>{
 assert.equal(layerDrawsInk({type:'image',src:'/assets/base'}),true);
 assert.equal(layerDrawsInk({type:'image',src:''}),false,'an image layer without a source draws nothing');
 assert.equal(layerDrawsInk({type:'image',src:'/assets/base',visible:false}),false);
 assert.equal(layerDrawsInk({type:'text',text:'Slow morning'}),true);
 assert.equal(layerDrawsInk({type:'text',text:'   \n  '}),false,'a text layer of whitespace draws nothing');
 assert.equal(layerDrawsInk(undefined),false);
});

test('the second artwork of an opposed wrap puts ink on a layout whose layers draw nothing',()=>{
 const wrap={id:'front',name:'Wrap',kind:'wrap',widthMm:220,heightMm:95,dpi:300,safeInsetMm:5,handleGapMm:20,views:['front']};
 const flat={id:'front',name:'Front',kind:'flat',widthMm:300,heightMm:400,dpi:300,safeInsetMm:5,handleGapMm:0,views:['front']};
 const blank={surfaceId:'front',mode:'opposed',secondaryArtworkUrl:'/assets/a22',layers:[{id:'image-1',type:'image',visible:false,src:'/assets/a11'}]};
 assert.equal(layoutDrawsInk(blank,wrap,'red'),true,'the wrap draws the second artwork on its own');
 assert.equal(layoutDrawsInk(blank,flat,'red'),false,'only a wrap reads the second artwork');
 assert.equal(layoutDrawsInk({...blank,mode:'single'},wrap,'red'),false,'only an opposed wrap draws it');
 assert.equal(layoutDrawsInk({...blank,secondaryArtworkUrl:''},wrap,'red'),false);
 assert.equal(layoutDrawsInk({...blank,layers:[{id:'text-1',type:'text',visible:true,text:'Slow morning'}]},flat,'red'),true);
});

test('a hidden layer leaves the visual shape of a layout untouched',()=>{
 const drawn={id:'text-1',type:'text',visible:true,text:'Slow morning',font:'Inter',weight:600,color:'#111111',align:'center',tracking:0,sizePt:24,x:.2,y:.2,width:.6,height:.2,rotation:0};
 const hidden={id:'image-1',type:'image',visible:false,src:'/assets/a11',x:.1,y:.1,width:.8,height:.8,rotation:0};
 assert.deepEqual(visualLayers([drawn,hidden]),visualLayers([{...hidden,x:.5,rotation:30},drawn]));
 assert.deepEqual(visualLayers([hidden]),[],'a list of hidden layers draws nothing over the product');
 assert.deepEqual(visualLayers([hidden]),visualLayers([]),
  'dropping the last layer that draws nothing leaves the same plain product');
 assert.deepEqual(visualLayers(undefined),[],'a layout without a stack reads as one that draws no layer');
});

test('a layer that draws nothing leaves the visual shape of a layout untouched',()=>{
 const drawn={id:'image-1',type:'image',visible:true,src:'/assets/a11',x:.1,y:.1,width:.8,height:.8,rotation:0};
 const blankText={id:'text-1',type:'text',visible:true,text:'  ',font:'Inter',weight:600,color:'#111111',align:'center',tracking:0,sizePt:24,x:.2,y:.2,width:.6,height:.2,rotation:0};
 const sourceless={id:'image-2',type:'image',visible:true,src:'',x:.3,y:.3,width:.2,height:.2,rotation:0};
 assert.deepEqual(visualLayers([drawn,blankText,sourceless]),visualLayers([drawn]),
  'an empty text and a sourceless image put no pixels on the product');
 assert.deepEqual(visualLayers([drawn,blankText]),visualLayers([{...blankText,font:'Playfair Display',x:.9},drawn]),
  'moving or restyling a layer that draws nothing keeps the approval of the mockup');
});

test('a layout without layers draws the artwork it resolves for the color',()=>{
 const flat={id:'front',name:'Front',kind:'flat',widthMm:300,heightMm:400,dpi:300,safeInsetMm:5,handleGapMm:0,views:['front']};
 const placement={x:.2,y:.2,width:.6,height:.6,rotation:0};
 const layout={surfaceId:'front',artworkUrl:'/assets/a11',placement};
 // The compositor only runs on layers, so a layerless layout reaches the surface through its flat artwork and a
 // dormant second artwork on a flat surface changes nothing about that reading.
 assert.equal(layoutDrawsInk(layout,flat,'red'),true);
 assert.equal(layoutDrawsInk({...layout,secondaryArtworkUrl:'/assets/a22'},flat,'red'),true);
 assert.equal(layoutDrawsInk({...layout,artworkUrl:''},flat,'red'),false);
 assert.equal(layoutDrawsInk({...layout,colorArtworks:{red:''}},flat,'red'),false,'a blank override prints the color without the artwork');
 assert.equal(layoutDrawsInk({...layout,artworkUrl:'',colorArtworks:{red:'/assets/a33'}},flat,'red'),true);
 assert.equal(layoutDrawsInk(undefined,flat,'red'),false);
});
