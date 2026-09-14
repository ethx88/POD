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

export function resolvePrintSurface(catalog,view) {
 const surface=catalog?.typeSnapshot?.surfaces?.find(s=>s.views.includes(view));
 if(!surface)return undefined;
 const override=catalog.typeSnapshot.sizes?.find(s=>s.id===catalog.selectedSizeId)?.surfaceOverrides?.[surface.id];
 return override?{...surface,...override}:surface;
}

// Default print zones (x0,y0,x1,y1 normalized on the template photo).
// Values mirror the bounding box of PRODUCT_SURFACES[kind][view].quad so legacy data renders unchanged.
export const DEFAULT_PRINT_ZONES=Object.freeze({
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
export function resolveSurfaceZone(surface,kind,view) {return normalizeZone(surface?.zone,kind,view);}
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
function round(value) {return Math.round(value*1e4)/1e4;}

const MIN_LAYER_SIZE=.02;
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
export function layersForColor(layout,colorId) {
 const layers=layout?.layers??[];
 const base=colorOverrideIndex(layout,colorId);
 if(base<0)return layers;
 const override=layout?.colorArtworks?.[colorId];
 return layers.map((layer,index)=>index===base?{...layer,src:override}:layer);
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
// hidden layer, a blank text or an image without a source moves or changes place in the list. The layered flag
// stays because an empty layer list falls back to the flat artwork, which a list of blank layers does not.
export function visualLayers(layers) {
 const list=Array.isArray(layers)?layers:[];
 return {layered:list.length>0,drawn:list.filter(layerDrawsInk).map(visualLayer)};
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
