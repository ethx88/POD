// Screening estimates bound ordinary raster work before Pango runs. They are not
// font metric guarantees; actual raster dimensions are checked independently.
export const TEXT_RASTER_LIMITS = Object.freeze({lines:64,dimension:8192,linePixels:4_000_000,layerPixels:8_000_000,requestPixels:16_000_000});
function reject(reason) {throw Object.assign(new Error(`Text raster budget exceeded: ${reason}`),{status:400});}
function positive(value,name) {if(typeof value!=='number'||!Number.isFinite(value)||value<=0)reject(name);}
export function textRasterDimensions(product,surface) {
  positive(surface?.widthMm,'surface width');positive(surface?.heightMm,'surface height');positive(surface?.dpi,'surface dpi');
  for(const key of ['exportWidth','exportHeight']) if(product[key]!==undefined)positive(product[key],key);
  const maximum=Math.max(320,Math.min(2400,Math.max(product.exportWidth??1200,product.exportHeight??1200)));
  const physicalWidth=surface.widthMm*surface.dpi/25.4,physicalHeight=surface.heightMm*surface.dpi/25.4;
  const scale=Math.min(1,maximum/Math.max(physicalWidth,physicalHeight));
  return {width:Math.max(1,Math.round(physicalWidth*scale)),height:Math.max(1,Math.round(physicalHeight*scale))};
}
export function planTextRaster(layer,width,height,surface) {
  positive(width,'canvas width');positive(height,'canvas height');positive(surface?.heightMm,'surface height');
  positive(layer?.sizePt,'font size');positive(layer?.width,'layer width');positive(layer?.height,'layer height');
  if(typeof layer.text!=='string'||layer.text.length>5000)reject('text');
  if(typeof layer.font!=='string'||!layer.font.trim()||layer.font.length>200)reject('font');
  if(typeof layer.weight!=='number'||!Number.isFinite(layer.weight)||layer.weight<100||layer.weight>1000)reject('font weight');
  if(typeof layer.color!=='string'||!/^#[0-9a-f]{6}$/i.test(layer.color))reject('font color');
  const tracking=layer.tracking??0;
  if(typeof tracking!=='number'||!Number.isFinite(tracking)||Math.abs(tracking)>1000)reject('tracking');
  const lines=layer.text.split('\n');
  if(layer.text.split(/\r\n|[\n\r\u0085\u2028\u2029]/).length>TEXT_RASTER_LIMITS.lines)reject('line count');
  const computedSize=layer.sizePt*25.4/72/surface.heightMm*height;
  if(!Number.isFinite(computedSize))reject('computed font size');
  const size=Math.max(1,Math.min(2400,computedSize));
  positive(size,'computed font size');
  const boxWidth=Math.max(1,Math.round(layer.width*width)),boxHeight=Math.max(1,Math.round(layer.height*height));
  if(!Number.isFinite(boxWidth*boxHeight)||boxWidth>TEXT_RASTER_LIMITS.dimension||boxHeight>TEXT_RASTER_LIMITS.dimension)reject('output dimensions');
  let pixels=boxWidth*boxHeight;
  for(const line of lines) {
    if(!line.trim())continue;
    let units=0;for(const character of line)units+=character==='\t'?32:4;
    const marks=Math.max(0,...[...line.matchAll(/\p{M}+/gu)].map(match=>[...match[0]].length));
    const estimatedWidth=Math.ceil(size*(units+Math.abs(tracking)/100*Math.max(0,line.length-1))+8);
    const embeddedLines=line.split(/[\r\u0085\u2028\u2029]/).length;
    const estimatedHeight=Math.ceil(size*4*(1+marks)*embeddedLines+8);
    const area=estimatedWidth*estimatedHeight;
    // A conservative em envelope is a pixel-cost screen, not an actual glyph edge.
    // Keep the independent actual raster dimension cap after Pango decodes the line.
    if(!Number.isFinite(area)||area>TEXT_RASTER_LIMITS.linePixels)reject('line dimensions');
    pixels+=area;
  }
  if(pixels>TEXT_RASTER_LIMITS.layerPixels)reject('layer pixels');
  return {lines,size,boxWidth,boxHeight,estimatedPixels:pixels};
}
export function assertTextRasterTotal(pixels) {
  if(!Number.isFinite(pixels)||pixels<0||pixels>TEXT_RASTER_LIMITS.requestPixels)reject('request pixels');
}
export function assertRenderedTextRaster(info,layerPixels,budget) {
  positive(info?.width,'actual width');positive(info?.height,'actual height');
  const pixels=info.width*info.height;
  if(info.width>TEXT_RASTER_LIMITS.dimension||info.height>TEXT_RASTER_LIMITS.dimension||pixels>TEXT_RASTER_LIMITS.linePixels)reject('actual dimensions');
  if(layerPixels+pixels>TEXT_RASTER_LIMITS.layerPixels)reject('actual layer pixels');
  assertTextRasterTotal(budget.actualPixels+pixels);budget.actualPixels+=pixels;
  return pixels;
}
// Check every authored layout at its most expensive enabled size. Variants reuse
// a print canvas and are alternatives, so their costs are not summed together.
export function assertCatalogTextRasterBudget(product) {
  const catalog=product?.catalog;if(!catalog)return;
  const enabled=[...new Set((catalog.variants??[]).filter(variant=>variant.enabled).map(variant=>variant.sizeId))];
  if(!enabled.length)enabled.push(catalog.selectedSizeId);
  const calendar=catalog.typeSnapshot.kind==='calendar'||catalog.typeSnapshot.templateKind==='calendar';
  let total=0;
  for(const layout of catalog.layouts??[]) {
    const base=catalog.typeSnapshot.surfaces.find(surface=>surface.id===layout.surfaceId);if(!base)reject('unknown surface');
    let worst=0;
    for(const sizeId of enabled) {
      const size=catalog.typeSnapshot.sizes.find(size=>size.id===sizeId);
      const surface={...base,...size?.surfaceOverrides?.[base.id]};
      const dimensions=textRasterDimensions(product,surface);let cost=0;
      for(const layer of layout.layers??[])if(layer.type==='text')cost+=planTextRaster(layer,dimensions.width,dimensions.height,surface).estimatedPixels;
      assertTextRasterTotal(cost);worst=Math.max(worst,cost);
    }
    // Calendar pages are alternatives; a snapshot renders one selected page.
    total=calendar?Math.max(total,worst):total+worst*Math.max(1,new Set(base.views??[]).size);
    assertTextRasterTotal(total);
  }
}
