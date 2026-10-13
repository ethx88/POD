import {newPrintZones} from './product-print-calibration.mjs';
// Shared physical bounds used by the editor and packaged backend.
function constrainPlacement(input,aspect) {
 const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
 let width=clamp(input.width,.0001,1),height=clamp(input.height,.0001,1);
 const rotation=((input.rotation%360)+360)%360;
 const rad=rotation*Math.PI/180,c=Math.abs(Math.cos(rad)),s=Math.abs(Math.sin(rad));
 let ex=(width*c+height*s/aspect)/2,ey=(width*s*aspect+height*c)/2;
 const fit=Math.min(1,.5/Math.max(ex,1e-9),.5/Math.max(ey,1e-9));
 width*=fit;height*=fit;ex*=fit;ey*=fit;
 return {x:clamp(input.x+width/2,ex,1-ex)-width/2,y:clamp(input.y+height/2,ey,1-ey)-height/2,width,height,rotation};
}

export function getPrintableRect(surface) {
 const inset=surface.safeInsetMm||0;
 const gap=surface.kind==='wrap'?(surface.handleGapMm||0)/2:0;
 const x=(inset+gap)/surface.widthMm;
 const y=inset/surface.heightMm;
 return {x,y,width:Math.max(.001,1-2*x),height:Math.max(.001,1-2*y)};
}
export function constrainSurfacePlacement(placement,surface) {
 const rect=getPrintableRect(surface);
 const inner={...placement,x:(placement.x-rect.x)/rect.width,y:(placement.y-rect.y)/rect.height,width:placement.width/rect.width,height:placement.height/rect.height};
 const bounded=constrainPlacement(inner,(surface.widthMm*rect.width)/(surface.heightMm*rect.height));
 return {...bounded,x:rect.x+bounded.x*rect.width,y:rect.y+bounded.y*rect.height,width:bounded.width*rect.width,height:bounded.height*rect.height};
}
export function resolveLayoutArtwork(layout,colorId) {return layout?.colorArtworks?.[colorId]??layout?.artworkUrl??'';}

export function resolvePrintSurface(catalog,view,surfaceId) {
 const calendar=catalog?.typeSnapshot?.kind==='calendar'||catalog?.typeSnapshot?.templateKind==='calendar';
 const selectedId=surfaceId??(calendar&&view==='front'?catalog.selectedSurfaceId:undefined);
 const surface=catalog?.typeSnapshot?.surfaces?.find(s=>s.views.includes(view)&&(selectedId==null||s.id===selectedId));
 if(selectedId!=null&&!surface)throw new Error('Unknown print surface for this view');
 if(!surface)return undefined;
 const override=catalog.typeSnapshot.sizes?.find(s=>s.id===catalog.selectedSizeId)?.surfaceOverrides?.[surface.id];
 return override?{...surface,...override}:surface;
}

export function resolvePrintSurfaces(catalog,view) {
 return (catalog?.typeSnapshot?.surfaces??[]).filter(surface=>surface.views.includes(view)).map(surface=>resolvePrintSurface(catalog,view,surface.id));
}

// Default print zones (x0,y0,x1,y1 normalized on the template photo).
// Values mirror the bounding box of PRODUCT_SURFACES[kind][view].quad so legacy data renders unchanged.
export const DEFAULT_PRINT_ZONES=Object.freeze({
 ...newPrintZones(),
 tshirt:{front:[.32,.29,.68,.72],back:[.32,.27,.68,.72]},
 sweatshirt:{front:[.32,.26,.68,.72],back:[.32,.24,.68,.72]},
 hoodie:{front:[.31,.365,.69,.6],back:[.31,.4,.69,.78]},
 mug:{front:[.18,.28,.58,.73],back:[.43,.28,.83,.73]},
 tote:{front:[.3,.48,.7,.79],back:[.3,.48,.7,.79]},
 poster:{front:[0,0,1,1],back:[0,0,1,1]},
});
const clamp01=v=>Math.min(1,Math.max(0,Number.isFinite(v)?v:0));
export function defaultPrintZone(kind,view) {return (DEFAULT_PRINT_ZONES[kind]||DEFAULT_PRINT_ZONES.tshirt)[view==='back'?'back':'front'];}
export function normalizeZone(zone,kind,view) {
 if(!Array.isArray(zone)||zone.length!==4||zone.some(v=>!Number.isFinite(v)))return [...defaultPrintZone(kind,view)];
 const x0=clamp01(Math.min(zone[0],zone[2])),y0=clamp01(Math.min(zone[1],zone[3]));
 return [x0,y0,Math.max(x0+.02,clamp01(Math.max(zone[0],zone[2]))),Math.max(y0+.02,clamp01(Math.max(zone[1],zone[3])))];
}
function validSurfaceQuad(quad) {
 if(!Array.isArray(quad)||quad.length!==4||quad.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>1||p.y<0||p.y>1))return false;
 let area=0;
 const turns=quad.map((a,i)=>{const b=quad[(i+1)%4],c=quad[(i+2)%4];area+=a.x*b.y-b.x*a.y;return (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);});
 return Math.abs(area)/2>=.002&&(turns.every(t=>t>1e-6)||turns.every(t=>t< -1e-6));
}
// Rectangle consumers use the quad's bounds; projection consumers retain its exact corners.
export function resolveSurfaceZone(surface,kind,view) {
 if(validSurfaceQuad(surface?.quad))return [Math.min(...surface.quad.map(p=>p.x)),Math.min(...surface.quad.map(p=>p.y)),Math.max(...surface.quad.map(p=>p.x)),Math.max(...surface.quad.map(p=>p.y))];
 return normalizeZone(surface?.zone,kind,view);
}
export function resolveSurfaceProjection(surface,kind,view) {
 return validSurfaceQuad(surface?.quad)?{quad:surface.quad}:{zone:resolveSurfaceZone(surface,kind,view)};
}
export function zoneToQuad(zone) {const [x0,y0,x1,y1]=zone;return [{x:x0,y:y0},{x:x1,y:y0},{x:x1,y:y1},{x:x0,y:y1}];}
export function zoneAspect(zone,imageWidth,imageHeight) {
 const w=(zone[2]-zone[0])*(imageWidth||1),h=(zone[3]-zone[1])*(imageHeight||1);
 return h>0?w/h:1;
}

// Clamp a layer inside the print zone using its rotated extents; shrinks the layer when it cannot fit.
export function fitLayer(layer,aspect) {
 const safeAspect=Number.isFinite(aspect)&&aspect>0?aspect:1;
 const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
 const finite=(v,fallback)=>Number.isFinite(v)?v:fallback;
 let width=clamp(finite(layer.width,.6),.02,1),height=clamp(finite(layer.height,.6),.02,1);
 const rotation=((finite(layer.rotation,0)%360)+360)%360;
 const rad=rotation*Math.PI/180,c=Math.abs(Math.cos(rad)),s=Math.abs(Math.sin(rad));
 let ex=(width*c+height*s/safeAspect)/2,ey=(width*s*safeAspect+height*c)/2;
 const fit=Math.min(1,.5/Math.max(ex,1e-9),.5/Math.max(ey,1e-9));
 width*=fit;height*=fit;ex*=fit;ey*=fit;
 const x=clamp(finite(layer.x,0)+width/2,ex,1-ex)-width/2;
 const y=clamp(finite(layer.y,0)+height/2,ey,1-ey)-height/2;
 return {...layer,x:round(x),y:round(y),width:round(width),height:round(height),rotation:round(rotation)};
}
// Fit an edited layer to the intersection of every enabled size's physical safe bounds.
// Keep full precision: rounding a coordinate can move rotated ink outside a narrow margin.
export function fitLayerToSurfaces(layer,surfaces) {
 if (!surfaces.length) return layer;
 const bounds=surfaces.map(surface=>({rect:getPrintableRect(surface),aspect:surface.widthMm/surface.heightMm}));
 let scale=1;
 for (const {rect,aspect} of bounds) {
  const {ex,ey}=layerExtents(layer.width,layer.height,layer.rotation,aspect);
  scale=Math.min(scale,rect.width/(2*Math.max(ex,1e-12)),rect.height/(2*Math.max(ey,1e-12)));
 }
 const width=layer.width*scale,height=layer.height*scale;
 let minX=0,maxX=1,minY=0,maxY=1;
 for (const {rect,aspect} of bounds) {
  const {ex,ey}=layerExtents(width,height,layer.rotation,aspect);
  minX=Math.max(minX,rect.x+ex);maxX=Math.min(maxX,rect.x+rect.width-ex);
  minY=Math.max(minY,rect.y+ey);maxY=Math.min(maxY,rect.y+rect.height-ey);
 }
 const centerX=layer.x+layer.width/2,centerY=layer.y+layer.height/2;
 // Preserve exact authored geometry when fitting would only introduce arithmetic drift.
 if(scale===1&&centerX>=minX-1e-12&&centerX<=maxX+1e-12&&centerY>=minY-1e-12&&centerY<=maxY+1e-12)return layer;
 const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
 return {...layer,width,height,x:clamp(centerX,minX,maxX)-width/2,y:clamp(centerY,minY,maxY)-height/2};
}
// The step every stored coordinate lands on.
const ROUND_STEP=1e-4;

// The slack a comparison of two overflows carries, so the arithmetic that rebuilds a box around its anchor does not
// read its own last bits as a box that moved.
const OVERFLOW_SLACK=1e-12;

function round(value) {return Math.round(value*1e4)/1e4;}

const MIN_LAYER_SIZE=.02;

// The corner or edge opposite the handle, in stage coordinates. resizeLayer leaves it where it was, so a resize that
// runs past the print zone has to shrink the box towards it instead of sliding the box off it.
function resizeAnchor(base,mode,aspect) {
 const rad=(Number.isFinite(base.rotation)?base.rotation:0)*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad);
 const pixelWidth=base.width*aspect;
 const ax=mode.includes('w')?pixelWidth/2:mode.includes('e')?-pixelWidth/2:0;
 const ay=mode.includes('n')?base.height/2:mode.includes('s')?-base.height/2:0;
 return {x:base.x+base.width/2+(ax*cos-ay*sin)/aspect,y:base.y+base.height/2+ax*sin+ay*cos};
}

// Half the width and half the height a rotated box reaches along each axis of the print zone. A box that turns spends
// both of its dimensions on both axes, so every fit below has to read the pair together.
function layerExtents(width,height,rotation,aspect) {
 const rad=((((Number.isFinite(rotation)?rotation:0)%360)+360)%360)*Math.PI/180;
 const c=Math.abs(Math.cos(rad)),sn=Math.abs(Math.sin(rad));
 return {ex:(width*c+height*sn/aspect)/2,ey:(width*sn*aspect+height*c)/2};
}

// How far past the border of the print zone a box reaches, read on the side that hangs out the furthest. A fit
// measures how far out a box is rather than only whether it is out: a layer fitLayer already stored can read a
// few millionths outside the zone, because every coordinate it writes lands on ROUND_STEP, and a fit that treats
// that leftover as a box hanging out of the zone has nothing left to shrink.
function zoneOverflow(box,aspect) {
 const {ex,ey}=layerExtents(box.width,box.height,box.rotation,aspect);
 const centerX=box.x+box.width/2,centerY=box.y+box.height/2;
 return Math.max(0,ex-centerX,centerX+ex-1,ey-centerY,centerY+ey-1);
}

// The box a resize leaves when each axis is scaled on its own around the anchor. resizeLayer holds the edge opposite
// the handle still, so an axis that shrinks pulls only its own side back towards that edge.
function scaledFromAnchor(layer,anchor,mode,aspect,widthScale,heightScale) {
 const rad=((((Number.isFinite(layer.rotation)?layer.rotation:0)%360)+360)%360)*Math.PI/180;
 const cos=Math.cos(rad),sin=Math.sin(rad);
 const width=layer.width*widthScale,height=layer.height*heightScale;
 const ax=(mode.includes('w')?1:mode.includes('e')?-1:0)*width*aspect/2;
 const ay=(mode.includes('n')?1:mode.includes('s')?-1:0)*height/2;
 const centerX=anchor.x-(ax*cos-ay*sin)/aspect,centerY=anchor.y-(ax*sin+ay*cos);
 return {...layer,x:centerX-width/2,y:centerY-height/2,width,height};
}

// The largest factor one axis may keep without reaching further out of the zone than the drag started, with the
// other axis held where the caller left it. Lowering the factor pulls the box towards the anchor and shrinks both
// extents, so the overflow falls as the factor falls and a bisection reads the crossing exactly: thirty rounds land
// far below the step fitLayer rounds to. The allowance is what the box already reached out before the pointer
// touched it, so a layer stored a few millionths out keeps its length instead of paying for that rounding, and an
// axis that still reaches further at the minimum size is not the one hanging out: it keeps its length too and the
// pass over the other axis carries the box in. The target carries the same step every stored coordinate lands on,
// because the side that decides the overflow is often the one the factor does not move: its reach is recomputed
// from a different centre on every round and wanders by a few machine epsilon, and an exact comparison reads that
// wander as a box growing out of the zone and walks the factor all the way down to the minimum. The slack that
// absorbs the wander is smaller than the step a coordinate is stored on by eight orders of magnitude, so it buys
// back the whole length of the axis without letting the box reach a rounding step further out than it started.
function axisFit(layer,anchor,mode,aspect,scales,axis,allowance) {
 const at=value=>{const pair=[...scales];pair[axis]=value;return scaledFromAnchor(layer,anchor,mode,aspect,pair[0],pair[1]);};
 const floor=Math.min(1,MIN_LAYER_SIZE/Math.max(1e-9,axis===0?layer.width:layer.height));
 const target=Math.max(allowance,zoneOverflow(at(floor),aspect))+OVERFLOW_SLACK;
 if(zoneOverflow(at(1),aspect)<=target)return 1;
 let low=floor,high=1;
 for(let step=0;step<30;step+=1){const mid=(low+high)/2;if(zoneOverflow(at(mid),aspect)<=target)low=mid;else high=mid;}
 return low;
}

// A drag without Shift stretches only the axes the handle holds, so the single scale a locked drag needs also shrinks
// a dimension the pointer never touched: dragging the east edge past the right border came back shorter as well as
// narrower. Each held axis takes its own factor instead. A rotated box spends both dimensions on both extents, so the
// first pass reads an axis against a partner that has not moved yet and a second one settles the pair. A box that
// cannot reach the zone this way, because the anchor itself sits outside it, falls back to the locked fit.
function unlockedFit(layer,base,anchor,mode,aspect) {
 const wide=mode.includes('w')||mode.includes('e'),tall=mode.includes('n')||mode.includes('s');
 const allowance=zoneOverflow(base,aspect);
 const scales=[1,1];
 for(let pass=0;pass<2;pass+=1) {
  if(wide)scales[0]=axisFit(layer,anchor,mode,aspect,scales,0,allowance);
  if(tall)scales[1]=axisFit(layer,anchor,mode,aspect,scales,1,allowance);
 }
 const box=scaledFromAnchor(layer,anchor,mode,aspect,scales[0],scales[1]);
 return zoneOverflow(box,aspect)<=allowance+ROUND_STEP&&Math.min(box.width,box.height)>=MIN_LAYER_SIZE?box:null;
}

// How far a box may grow from an anchor before a rotated corner leaves the zone. Scaling the box and its offset from
// the anchor by one factor keeps the ratio Shift locks and leaves the anchor exactly where the pointer found it,
// which clamping the unrotated x and y on their own does not.
function anchorFit(layer,anchor,aspect) {
 const {ex,ey}=layerExtents(layer.width,layer.height,layer.rotation,aspect);
 const centerX=layer.x+layer.width/2,centerY=layer.y+layer.height/2;
 const limit=(anchorValue,center,extent)=>{
  const reach=center-anchorValue;
  return Math.min(
   reach+extent>1e-9?(1-anchorValue)/(reach+extent):1,
   extent-reach>1e-9?anchorValue/(extent-reach):1,
  );
 };
 return Math.max(0,Math.min(1,limit(anchor.x,centerX,ex),limit(anchor.y,centerY,ey)));
}

// Fits a resized layer back inside the print zone around the handle the pointer is not holding. A move or a rotation
// has no such handle and falls back to the clamp that slides the box in.
export function fitResizedLayer(layer,base,mode,aspect,lockAspect=false) {
 const ratio=Number.isFinite(aspect)&&aspect>0?aspect:1;
 if(mode==='move'||mode==='rotate')return fitLayer(layer,ratio);
 const anchor=resizeAnchor(base,mode,ratio);
 const reach=anchorFit(layer,anchor,ratio);
 if(reach>=1)return fitLayer(layer,ratio);
 // The per-axis fit runs before the one scale, and before the minimum size that scale carries. A drag whose
 // untouched dimension already sits at the minimum floors that one scale at 1, and a fit that reads the floor first
 // hands the box straight to the clamp: the layer comes back shrunk on both axes and under the minimum it was meant
 // to defend, though the axis the pointer never held had a length it could have kept.
 if(!lockAspect) {
  const eased=unlockedFit(layer,base,anchor,mode,ratio);
  if(eased)return fitLayer(eased,ratio);
 }
 // One scale carries both dimensions, so the minimum size has to reach them through that scale too: flooring the
 // width and the height on their own would let the short side of a thin box stop shrinking while the long side keeps
 // going, which is the locked ratio Shift promised, gone.
 const floor=Math.min(1,MIN_LAYER_SIZE/Math.max(1e-9,Math.min(layer.width,layer.height)));
 const scale=Math.max(reach,floor);
 if(scale>=1)return fitLayer(layer,ratio);
 const width=layer.width*scale,height=layer.height*scale;
 const centerX=anchor.x+(layer.x+layer.width/2-anchor.x)*scale;
 const centerY=anchor.y+(layer.y+layer.height/2-anchor.y)*scale;
 return fitLayer({...layer,x:centerX-width/2,y:centerY-height/2,width,height},ratio);
}
// Resizes a layer from one of its handles. The box is normalized against the print zone while it rotates in
// zone pixels, so the pointer delta and the box travel through the pixel frame of the zone: aspect is the
// zone width over its height. lockAspect is the Shift modifier, keeping the original ratio so the pointer
// only decides how much the box grows or shrinks.
export function resizeLayer(base,mode,dx,dy,lockAspect=false,aspect=1) {
 if(mode==='rotate')return base;
 if(mode==='move')return {...base,x:base.x+dx,y:base.y+dy};
 const ratio=Number.isFinite(aspect)&&aspect>0?aspect:1;
 const west=mode.includes('w'),east=mode.includes('e'),north=mode.includes('n'),south=mode.includes('s');
 const rad=(Number.isFinite(base.rotation)?base.rotation:0)*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad);
 const pixelWidth=base.width*ratio,minWidth=MIN_LAYER_SIZE*ratio;
 const stageX=dx*ratio,stageY=dy;
 const lx=stageX*cos+stageY*sin,ly=stageY*cos-stageX*sin;
 let x0=-pixelWidth/2,y0=-base.height/2,x1=pixelWidth/2,y1=base.height/2;
 if(west)x0=Math.min(x1-minWidth,x0+lx);
 if(east)x1=Math.max(x0+minWidth,x1+lx);
 if(north)y0=Math.min(y1-MIN_LAYER_SIZE,y0+ly);
 if(south)y1=Math.max(y0+MIN_LAYER_SIZE,y1+ly);
 let width=x1-x0,height=y1-y0;
 if(lockAspect) {
  const shape=Math.max(pixelWidth,minWidth)/Math.max(base.height,MIN_LAYER_SIZE);
  if((west||east)&&(north||south)) {
   // A corner handle follows whichever axis the pointer pushed further, so an inward drag shrinks the box too.
   const leading=Math.abs(lx)*base.height>=Math.abs(ly)*pixelWidth?width/pixelWidth:height/base.height;
   const scale=Math.max(leading,minWidth/pixelWidth,MIN_LAYER_SIZE/base.height);
   width=pixelWidth*scale;
   height=base.height*scale;
  } else if(west||east) {
   height=Math.max(MIN_LAYER_SIZE,width/shape);
   width=height*shape;
  } else {
   width=Math.max(minWidth,height*shape);
   height=width/shape;
  }
  // fitLayer clamps each axis on its own, so shrink both by one factor first to keep the ratio intact.
  const cap=Math.min(1,ratio/width,1/height);
  width*=cap;
  height*=cap;
 }
 // The dragged edge moves, the opposite one stays put; a free axis grows around the original center.
 if(west){x0=x1-width;} else if(east){x1=x0+width;} else {x0=-width/2;x1=width/2;}
 if(north){y0=y1-height;} else if(south){y1=y0+height;} else {y0=-height/2;y1=height/2;}
 // The box rotates around its center, so the center moved in the layer frame has to travel back to the stage.
 const cx=(x0+x1)/2,cy=(y0+y1)/2;
 const x=base.x+base.width/2+(cx*cos-cy*sin)/ratio-width/ratio/2;
 const y=base.y+base.height/2+cx*sin+cy*cos-height/2;
 return {...base,x,y,width:width/ratio,height};
}

// Index of the base image layer the artwork of a color replaces, or -1 where that color draws the stack as it is
// stored.
function colorOverrideIndex(layout,colorId) {
 const override=layout?.colorArtworks?.[colorId];
 // A blank override is a deliberate one: the color prints without the base image, the same reading
 // resolveLayoutArtwork gives it, so only a missing entry falls back to the artwork of the layout.
 if(override===undefined||override===layout?.artworkUrl)return -1;
 return (layout?.layers??[]).findIndex(layer=>layer.type==='image');
}

// Whether the artwork of a color changes the ink the stack of a layout draws. An entry exists on plenty of layouts
// that renders the same pixels as the stored stack: one that lands on a layer the compositor skips anyway, and one
// that names the source that layer already carries. Anything comparing what two renderers drew reads the ink rather
// than the presence of an entry, or it retires a mockup over a source no one ever painted.
export function colorChangesInk(layout,colorId) {
 const base=colorOverrideIndex(layout,colorId);
 if(base<0)return false;
 const stored=(layout?.layers??[])[base];
 const drawn={...stored,src:layout.colorArtworks[colorId]};
 if(!layerDrawsInk(stored)&&!layerDrawsInk(drawn))return false;
 return stored.src!==drawn.src;
}

// A layout can hold one artwork per product color. That override replaces the source of the base image layer,
// the same layer layoutWithLayers keeps in sync with layout.artworkUrl.
// Automatic ink is an explicit stored opt-in; legacy and manually colored text keep their color.
export function resolveLayerTextColor(layer,productColor) {
 if(layer.type!=='text'||layer.autoContrast!==true||!/^#[0-9a-f]{6}$/i.test(productColor??''))return layer.color;
 const luminance=hex=> {
  const channels=[1,3,5].map(offset=>parseInt(hex.slice(offset,offset+2),16)/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
  return .2126*channels[0]+.7152*channels[1]+.0722*channels[2];
 };
 const paper=luminance(productColor),dark=luminance('#292d27');
 const darkContrast=(Math.max(paper,dark)+.05)/(Math.min(paper,dark)+.05);
 const whiteContrast=1.05/(paper+.05);
 return whiteContrast>darkContrast?'#ffffff':'#292d27';
}
export function layersForColor(layout,colorId,productColor) {
 const layers=layout?.layers??[];
 const base=colorOverrideIndex(layout,colorId);
 const override=layout?.colorArtworks?.[colorId];
 return layers.map((layer,index)=> {
  if(index===base)return {...layer,src:override};
  if(layer.type==='text'&&layer.autoContrast===true&&productColor)return {...layer,color:resolveLayerTextColor(layer,productColor)};
  return layer;
 });
}

// Only what composeLayers reads changes the pixels a layer draws: ids, names, lock flags and the design
// reference do not. Fingerprints of a saved mockup compare this shape so a nonvisual edit keeps the approval.
// The text color lands on a fill key because the visual fingerprint drops every key literally named color.
export function visualLayer(layer) {
 const box={type:layer.type,x:layer.x,y:layer.y,width:layer.width,height:layer.height,rotation:layer.rotation};
 return layer.type==='text'
  ?{...box,text:layer.text,font:layer.font,weight:layer.weight,sizePt:layer.sizePt,fill:layer.color,align:layer.align,tracking:layer.tracking}
  :{...box,src:layer.src};
}

// composeLayers leaves the canvas untouched for a hidden layer, for an image layer without a source and for a
// text layer whose text is blank. A layer that draws nothing cannot put ink on the product, so a layout made only
// of such layers exports a plain product.
export function layerDrawsInk(layer) {
 if(!layer||layer.visible===false)return false;
 return layer.type==='text'?!!(layer.text||'').trim():!!layer.src;
}

// An opposed wrap draws its second artwork on its own, half a turn away from the layers, so that artwork puts ink
// on the product even when every layer of the stack draws nothing. Anything that reads the ink of a surface has to
// count it, or a layout whose only content is that second artwork renders as a plain product. Without layers the
// compositor never runs and the surface draws the artwork the layout resolves for the color, so that artwork is
// the whole ink of the layout.
export function layoutDrawsInk(layout,surface,colorId) {
 if(surface?.kind==='wrap'&&layout?.mode==='opposed'&&layout?.secondaryArtworkUrl)return true;
 if(!layout?.layers?.length)return !!resolveLayoutArtwork(layout,colorId);
 return layersForColor(layout,colorId).some(layerDrawsInk);
}

// A layer that draws nothing leaves no trace in the pixels: dropping it here keeps the fingerprint stable when a
// hidden layer, a blank text or an image without a source moves or changes place in the list. Whether the list held
// anything at all leaves with them: a stack that draws nothing renders the plain product, the same pixels an empty
// stack renders once its flat fallback resolves to no artwork, and the caller carries that fallback on its own key.
export function visualLayers(layers) {
 return (Array.isArray(layers)?layers:[]).filter(layerDrawsInk).map(visualLayer);
}

// Two-way migration between the legacy artworkUrl/placement pair and the layer list.
export function layersFromLayout(layout) {
 if(Array.isArray(layout?.layers)&&layout.layers.length)return layout.layers;
 if(!layout?.artworkUrl)return [];
 return [{id:`${layout.surfaceId||'surface'}-base`,type:'image',name:'Thiết kế',visible:true,locked:false,src:layout.artworkUrl,designId:layout.designId,...layout.placement}];
}
export function layoutWithLayers(layout,layers) {
 const base=layers.find(layer=>layer.type==='image');
 const placement=base?{x:base.x,y:base.y,width:base.width,height:base.height,rotation:base.rotation}:layout.placement;
 return {...layout,layers,artworkUrl:base?base.src:'',designId:base?.designId,placement};
}
