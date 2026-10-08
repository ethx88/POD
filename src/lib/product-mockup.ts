import {constrainSurfacePlacement, layersForColor, layoutDrawsInk, normalizeZone, resolveLayoutArtwork, resolvePrintSurface, resolvePrintSurfaces, zoneToQuad} from '../../shared/print-layout.mjs';
import type { Layer, Placement, PrintZone, Product, PrintSurface, SurfaceLayout } from '../../shared/types';
import { constrainPlacement, drawFlatArtwork } from '../editor/geometry.mjs';
import { composeLayers, ensureFontsReady } from '../editor/layer-composite';
import {
  edgeOpacity,
  fitArtworkWindow,
  getSurfaceConfig,
  inverseBilinear,
  inverseSurfaceProjection,
  normalizeView,
  samplePremultipliedBilinear,
} from './product-surfaces.mjs';

export type ProductMockupOptions = {
  view?: 'front' | 'back';
  surfaceId?: string;
  maxDimension?: number;
  zone?: PrintZone;
  // The caller flattened the selected surface into product.artworkUrl; other panels retain their catalog layers.
  compositedArtwork?: boolean;
  // An export fails loudly when a layer source will not decode, so a saved file never quietly misses content.
  strict?: boolean;
};

const IMAGE_CACHE_LIMIT = 24;
const imageCache = new Map<string, Promise<HTMLImageElement>>();

export async function renderProductMockup(product: Product, options: ProductMockupOptions = {}): Promise<HTMLCanvasElement> {
  const view = normalizeView(options.view);
  const catalog = product.catalog;
  const printSurface = resolvePrintSurface(catalog, view, options.surfaceId);
  if (options.surfaceId && !printSurface) throw new Error('Vùng in đã chọn không tồn tại trên mặt này.');
  const printSurfaces = catalog?.typeSnapshot.templateKind === 'calendar'
    ? (printSurface ? [printSurface] : []) : resolvePrintSurfaces(catalog, view);
  const layout = catalog?.layouts.find(l=>l.surfaceId===printSurface?.id);
  if(catalog) {
    const variant=catalog.variants.find(v=>v.colorId===catalog.selectedColorId&&v.sizeId===catalog.selectedSizeId);
    product={...product,kind:catalog.typeSnapshot.templateKind,color:variant?.colorHex??product.color};
    if(layout&&printSurface) {
      const size={exportWidth:Math.round(printSurface.widthMm*printSurface.dpi/25.4),exportHeight:Math.round(printSurface.heightMm*printSurface.dpi/25.4)};
      const url=resolveLayoutArtwork(layout,catalog.selectedColorId);
      product=options.compositedArtwork?{...product,...size}:{...product,...size,...(view==='front'?{artworkUrl:url,placement:layout.placement}:{backArtworkUrl:url,backPlacement:layout.placement})};
    }
  }
  // A catalog view without a printable surface is intentionally blank. Legacy fields
  // may survive a type update, but cannot create a new print surface on the back.
  if (catalog && !printSurface) product = {...product, artworkUrl: '', backArtworkUrl: ''};
  const maxDimension = clamp(Math.round(options.maxDimension ?? 1400), 320, 2400);
  // A layout with layers carries text as well as images, so the shared compositor draws it instead of the flat placement.
  // The stack is read as a list, not as anything carrying a count: a record that reached storage before the validator
  // read the stack field by field would otherwise throw in the middle of a draw instead of rendering the flat artwork.
  const layerArtwork = Array.isArray(layout?.layers) && layout.layers.length && printSurface && !options.compositedArtwork ? layersForColor(layout, catalog!.selectedColorId, product.color) : undefined;
  if (product.kind === 'poster') return renderPoster(product, view, maxDimension, layerArtwork ? await composeSurfaceLayers(layerArtwork, printSurface!, options.strict) : undefined);

  const baseSurface = getSurfaceConfig(product.kind, view, catalog ? catalog.typeSnapshot.templateAssetRevision : product.templateAssetRevision);
  const surface = baseSurface;
  const [template, materialImage, coverageImage, shadowImage] = await Promise.all([
    loadImage(surface.templateUrl),
    loadImage(surface.materialLayerUrl),
    loadImage(surface.coverageLayerUrl),
    loadImage(surface.shadowLayerUrl),
  ]);
  const crop = surface.templateView;
  const sourceX = Math.round(template.naturalWidth * crop.x);
  const sourceY = Math.round(template.naturalHeight * crop.y);
  const sourceWidth = Math.max(1, Math.round(template.naturalWidth * crop.width));
  const sourceHeight = Math.max(1, Math.round(template.naturalHeight * crop.height));
  const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = createCanvas(width, height);
  const context = getContext(canvas);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  const displacementSource = cropLayer(template, sourceX, sourceY, sourceWidth, sourceHeight, width, height);
  const originalPixels = getContext(displacementSource).getImageData(0, 0, width, height);
  const materialCanvas = cropLayer(materialImage, sourceX, sourceY, sourceWidth, sourceHeight, width, height);
  const coverageCanvas = cropLayer(coverageImage, sourceX, sourceY, sourceWidth, sourceHeight, width, height);
  const shadowCanvas = cropLayer(shadowImage, sourceX, sourceY, sourceWidth, sourceHeight, width, height);
  // Non-printable rubber bases and wooden stretchers keep their photographed
  // materials. Their native RGBA already contains coverage, applied once here.
  if (surface.preserveSourceColor) {
    context.fillStyle = normalizeBackgroundColor(product.mockupBackgroundColor);
    context.fillRect(0, 0, width, height);
    context.drawImage(shadowCanvas, 0, 0);
    context.drawImage(coverageCanvas, 0, 0);
    return canvas;
  }
  const productCanvas = createProductColorLayer(width, height, product.color);
  const productContext = getContext(productCanvas);
  const blankProductCanvas = createCanvas(width, height);
  const blankProductContext = getContext(blankProductCanvas);
  blankProductContext.drawImage(productCanvas, 0, 0);
  blankProductContext.drawImage(materialCanvas, 0, 0);

  let hasInk = false;
  // Every physical panel draws independently before optical material and native coverage.
  const panels: (PrintSurface | undefined)[] = catalog ? printSurfaces : [undefined];
  for (const panel of panels) {
    const panelLayout = catalog?.layouts.find((candidate) => candidate.surfaceId === panel?.id);
    const selected = !catalog || panel?.id === printSurface?.id;
    const preComposited = !!options.compositedArtwork && selected;
    const artworkUrl = panelLayout && !preComposited
      ? resolveLayoutArtwork(panelLayout, catalog!.selectedColorId)
      : catalog && !selected ? '' : view === 'front' ? product.artworkUrl : (product.backArtworkUrl ?? '');
    const fromLayout = !!panelLayout && !!panel && !preComposited
      && layoutDrawsInk(panelLayout, panel, catalog!.selectedColorId);
    if (!artworkUrl && !fromLayout) continue;
    hasInk = true;
    const layered = !!panelLayout?.layers?.length && !preComposited;
    const artwork = artworkUrl && !layered ? await loadImage(artworkUrl) : undefined;
    const placement = view === 'front' ? product.placement : (product.backPlacement ?? product.placement);
    const flat = panel
      ? await renderCatalogArtwork(artwork, panelLayout ?? {surfaceId: panel.id, artworkUrl, placement}, panel, catalog!.selectedColorId, options.strict, preComposited, product.color)
      : renderFlatArtwork(artwork!, placement, product.exportWidth ?? 1800, product.exportHeight ?? 2400);
    const nativeBounds = panel?.quad?.length === 4 ? [
      Math.min(...panel.quad.map(point => point.x)), Math.min(...panel.quad.map(point => point.y)),
      Math.max(...panel.quad.map(point => point.x)), Math.max(...panel.quad.map(point => point.y)),
    ] : undefined;
    const zoneChangesProjection = selected && options.zone && (!nativeBounds || options.zone.some((value, index) => Math.abs(value - nativeBounds[index]) > 1e-6));
    const overrideQuad = zoneChangesProjection ? zoneToQuad(normalizeZone(options.zone, product.kind, view))
      : panel?.quad?.length === 4 ? panel.quad
      : panel?.zone ? zoneToQuad(normalizeZone(panel.zone, product.kind, view)) : undefined;
    const panelConfig = overrideQuad ? {...baseSurface, quad: overrideQuad} : baseSurface;
    compositeWarpedArtwork(productContext, originalPixels, flat, panelConfig, panel?.kind === 'wrap' ? (view === 'front' ? [0, .5] : [.5, 1]) : undefined);
  }
  productContext.drawImage(materialCanvas, 0, 0);
  if (hasInk) restoreOcclusions(productContext, blankProductCanvas, surface.occlusions, width, height);
  // Apply native product coverage exactly once, after all material and ink.
  // No backdrop RGB is present in the product layers, including partial edges.
  productContext.globalCompositeOperation = 'destination-in';
  productContext.drawImage(coverageCanvas, 0, 0);
  productContext.globalCompositeOperation = 'source-over';
  context.fillStyle = normalizeBackgroundColor(product.mockupBackgroundColor);
  context.fillRect(0, 0, width, height);
  context.drawImage(shadowCanvas, 0, 0);
  context.drawImage(productCanvas, 0, 0);
  return canvas;
}

export async function renderCatalogArtwork(image:HTMLImageElement|undefined,layout:SurfaceLayout,surface:PrintSurface,colorId:string,strict?:boolean,preComposited?:boolean,productColor?:string) {
 const scale=Math.min(1,1200/Math.max(surface.widthMm*surface.dpi/25.4,surface.heightMm*surface.dpi/25.4));
 const width=Math.max(1,Math.round(surface.widthMm*surface.dpi/25.4*scale));
 const height=Math.max(1,Math.round(surface.heightMm*surface.dpi/25.4*scale));
 const canvas=createCanvas(width,height); const context=getContext(canvas);
 // A pre composited image already carries every layer of the zone, so it covers the zone whole.
 const composited=preComposited?image:layout.layers?.length?await composeSurfaceLayers(layersForColor(layout,colorId,productColor),surface,strict):undefined;
 if(composited)context.drawImage(composited,0,0,width,height);
 else if(image)drawFlatArtwork(context,image,constrainSurfacePlacement(layout.placement,surface),width,height);
 if(surface.kind==='wrap'&&layout.mode==='opposed') {
  const secondary=layout.secondaryArtworkUrl?await loadImage(layout.secondaryArtworkUrl):composited?undefined:image;
  const placement=layout.secondaryPlacement??{...layout.placement,x:layout.placement.x+.5};
  if(secondary)drawFlatArtwork(context,secondary,constrainSurfacePlacement(placement,surface),width,height);
  // Without a second artwork the composited layers repeat half a turn away, drawn twice so the copy wraps across the seam.
  else if(composited) {
   const shift=Math.round(width/2);
   context.drawImage(composited,shift,0,width,height);
   context.drawImage(composited,shift-width,0,width,height);
  }
 }
 return context.getImageData(0,0,width,height);
}

function renderFlatArtwork(image: HTMLImageElement, placement: Placement, outputWidth: number, outputHeight: number) {
  const safeWidth = Math.max(1, Math.round(outputWidth));
  const safeHeight = Math.max(1, Math.round(outputHeight));
  const scale = Math.min(1, 1200 / Math.max(safeWidth, safeHeight));
  const width = Math.max(1, Math.round(safeWidth * scale));
  const height = Math.max(1, Math.round(safeHeight * scale));
  const canvas = createCanvas(width, height);
  const context = getContext(canvas);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  drawFlatArtwork(context, image, constrainPlacement(placement, safeWidth / safeHeight), width, height);
  return context.getImageData(0, 0, width, height);
}

function compositeWarpedArtwork(
  context: CanvasRenderingContext2D,
  source: ImageData,
  artwork: ImageData,
  surface: ReturnType<typeof getSurfaceConfig>,
  viewport?:number[],
) {
  const width = source.width;
  const height = source.height;
  const quad = surface.quad;
  const minX = clamp(Math.floor(Math.min(...quad.map(({ x }: { x: number }) => x)) * width), 0, width - 1);
  const maxX = clamp(Math.ceil(Math.max(...quad.map(({ x }: { x: number }) => x)) * width), 0, width - 1);
  const minY = clamp(Math.floor(Math.min(...quad.map(({ y }: { y: number }) => y)) * height), 0, height - 1);
  const maxY = clamp(Math.ceil(Math.max(...quad.map(({ y }: { y: number }) => y)) * height), 0, height - 1);
  const layer = context.createImageData(width, height);
  const radius = Math.max(2, Math.round(Math.min(width, height) * .004));
  const artworkWindow = fitArtworkWindow(quad, width, height, artwork.width * (viewport ? viewport[1]-viewport[0] : 1) / artwork.height);

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const projected = inverseBilinear(quad, (x + .5) / width, (y + .5) / height);
      if (!projected) continue;
      const uv = inverseSurfaceProjection(projected.u, projected.v, surface.cylindricalArc, surface.cylindricalSag, surface.verticalArc);
      if (uv.u < artworkWindow.uMin || uv.u > artworkWindow.uMax || uv.v < artworkWindow.vMin || uv.v > artworkWindow.vMax) continue;
      let u = (uv.u - artworkWindow.uMin) / (artworkWindow.uMax - artworkWindow.uMin);
      let v = (uv.v - artworkWindow.vMin) / (artworkWindow.vMax - artworkWindow.vMin);
      const gradientX = luminanceAt(source.data, width, height, x + radius, y) - luminanceAt(source.data, width, height, x - radius, y);
      const gradientY = luminanceAt(source.data, width, height, x, y + radius) - luminanceAt(source.data, width, height, x, y - radius);
      u -= (gradientX / 255) * .02 * surface.displacement;
      v -= (gradientY / 255) * .014 * surface.displacement;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const ink = samplePremultipliedBilinear(artwork, viewport ? viewport[0]+u*(viewport[1]-viewport[0]) : u, v);
      if (ink.a === 0) continue;
      const offset = (y * width + x) * 4;
      layer.data[offset] = ink.r;
      layer.data[offset + 1] = ink.g;
      layer.data[offset + 2] = ink.b;
      layer.data[offset + 3] = Math.round(ink.a * edgeOpacity(u, v));
    }
  }
  const layerCanvas = createCanvas(width, height);
  getContext(layerCanvas).putImageData(layer, 0, 0);
  context.drawImage(layerCanvas, 0, 0);
}

function renderPoster(product: Product, view: 'front' | 'back', maxDimension: number, layerCanvas?: CanvasImageSource) {
  const canvas = createCanvas(maxDimension, maxDimension);
  const context = getContext(canvas);
  context.fillStyle = normalizeBackgroundColor(product.mockupBackgroundColor);
  context.fillRect(0, 0, canvas.width, canvas.height);

  const artworkWidth = Math.max(1, product.exportWidth ?? 1800);
  const artworkHeight = Math.max(1, product.exportHeight ?? 2400);
  const aspect = artworkWidth / artworkHeight;
  const availableWidth = maxDimension * .62;
  const availableHeight = maxDimension * .76;
  const paperWidth = Math.min(availableWidth, availableHeight * aspect);
  const paperHeight = paperWidth / aspect;
  const x = (maxDimension - paperWidth) / 2;
  const y = (maxDimension - paperHeight) / 2;
  const frame = Math.max(9, Math.round(maxDimension * .018));
  context.save();
  context.shadowColor = 'rgba(40, 32, 24, .28)';
  context.shadowBlur = maxDimension * .045;
  context.shadowOffsetY = maxDimension * .025;
  context.fillStyle = '#493e31';
  context.fillRect(x - frame, y - frame, paperWidth + frame * 2, paperHeight + frame * 2);
  context.shadowColor = 'transparent';
  context.fillStyle = product.color;
  context.fillRect(x, y, paperWidth, paperHeight);
  context.restore();

  const artworkUrl = view === 'front' ? product.artworkUrl : (product.backArtworkUrl ?? '');
  const placement = view === 'front' ? product.placement : (product.backPlacement ?? product.placement);
  const paint = (image: CanvasImageSource, fill: boolean) => {
    context.save();
    context.translate(x, y);
    context.beginPath();
    context.rect(0, 0, paperWidth, paperHeight);
    context.clip();
    context.scale(paperWidth / artworkWidth, paperHeight / artworkHeight);
    if (fill) context.drawImage(image, 0, 0, artworkWidth, artworkHeight);
    else drawFlatArtwork(context, image as HTMLImageElement, constrainPlacement(placement, aspect), artworkWidth, artworkHeight);
    context.restore();
    return canvas;
  };
  if (layerCanvas) return Promise.resolve(paint(layerCanvas, true));
  if (!artworkUrl) return canvas;
  return loadImage(artworkUrl).then((image) => paint(image, false));
}

// Flattens the layers of a surface into a canvas at the print resolution of that surface.
async function composeSurfaceLayers(layers: Layer[], surface: PrintSurface, strict?: boolean) {
  const scale = Math.min(1, 1200 / Math.max(surface.widthMm * surface.dpi / 25.4, surface.heightMm * surface.dpi / 25.4));
  const width = Math.max(1, Math.round(surface.widthMm * surface.dpi / 25.4 * scale));
  const height = Math.max(1, Math.round(surface.heightMm * surface.dpi / 25.4 * scale));
  await ensureFontsReady(layers);
  return await composeLayers(layers, {width, height, zoneHeightMm: surface.heightMm, strict}) as CanvasImageSource;
}

function cropLayer(
  image: HTMLImageElement,
  sourceX: number,
  sourceY: number,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
) {
  const canvas = createCanvas(width, height);
  const context = getContext(canvas);
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
  return canvas;
}

function createProductColorLayer(width: number, height: number, color: string) {
  const canvas = createCanvas(width, height);
  const context = getContext(canvas);
  context.fillStyle = normalizeColor(color);
  context.fillRect(0, 0, width, height);
  return canvas;
}

function restoreOcclusions(
  context: CanvasRenderingContext2D,
  base: HTMLCanvasElement,
  occlusions: readonly (readonly { x: number; y: number }[])[],
  width: number,
  height: number,
) {
  for (const polygon of occlusions) {
    if (polygon.length < 3) continue;
    context.save();
    context.beginPath();
    context.moveTo(polygon[0].x * width, polygon[0].y * height);
    for (const point of polygon.slice(1)) context.lineTo(point.x * width, point.y * height);
    context.closePath();
    context.clip();
    context.drawImage(base, 0, 0);
    context.restore();
  }
}

function normalizeColor(value: string) {
  return /^#[\da-f]{6}$/i.test(value) ? value : '#e8e4db';
}

function luminanceAt(data: Uint8ClampedArray, width: number, height: number, x: number, y: number) {
  const safeX = clamp(Math.round(x), 0, width - 1);
  const safeY = clamp(Math.round(y), 0, height - 1);
  const offset = (safeY * width + safeX) * 4;
  return rgbLuminance(data[offset], data[offset + 1], data[offset + 2]);
}

function rgbLuminance(r: number, g: number, b: number) {
  return r * .2126 + g * .7152 + b * .0722;
}

function loadImage(url: string) {
  const cached = imageCache.get(url);
  if (cached) {
    imageCache.delete(url);
    imageCache.set(url, cached);
    return cached;
  }
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Không thể tải ảnh mockup: ${url}`));
    image.src = url;
  });
  imageCache.set(url, promise);
  while (imageCache.size > IMAGE_CACHE_LIMIT) imageCache.delete(imageCache.keys().next().value as string);
  promise.catch(() => imageCache.delete(url));
  return promise;
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function getContext(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Trình duyệt không hỗ trợ Canvas 2D.');
  return context;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeBackgroundColor(color?: string) {
  return /^#[0-9a-f]{6}$/i.test(color ?? '') ? color! : '#e8e6e2';
}
