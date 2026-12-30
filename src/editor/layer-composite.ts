// Off-DOM compositor shared by the 2D preview and the PNG export so both stay pixel identical.
// The layers are drawn on an OffscreenCanvas when available; decoded sources are cached per URL and
// every job carries a generation number so a stale result never lands on the canvas.
import type {Layer, TextLayer} from '../../shared/types';
import {fontStack, normalizeFont, normalizeWeight} from '../../shared/fonts.mjs';
import {textLineOffset} from './geometry.mjs';
import {withPngPrintDensity} from '../lib/png-print-density';

// strict turns a source that will not decode into a rejection instead of a missing layer. An export sets it
// so the saved file never claims success while a layer is absent; a preview leaves it off to stay usable.
// Only explicit flat-print downloads request density metadata; preview and legacy callers leave it unset.
export interface CompositeOptions {width:number; height:number; zoneHeightMm:number; strict?:boolean; imageFit?:'fill'|'contain'|Record<string, 'contain'>; printDpi?:number}
type Surface = OffscreenCanvas | HTMLCanvasElement;

const PT_TO_MM = 25.4 / 72;
// The stage asks for line widths as a multiple of the font size, so it measures at a size big enough that rounding
// inside measureText stays far below a pixel of the rendered layer.
const MEASURE_SIZE = 100;
// Width of one character of the fallback estimate, used where no canvas can measure the glyphs.
const ESTIMATED_EM = .58;
const sources = new Map<string, Promise<CanvasImageSource>>();
let measureContext: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined;
let segmenter: Intl.Segmenter | null | undefined;

export function layersFingerprint(layers: Layer[]) {
  return layers.map((layer) => layer.visible === false ? '' : layer.type === 'image'
    ? `i:${layer.id}:${layer.src}:${layer.x}:${layer.y}:${layer.width}:${layer.height}:${layer.rotation}`
    : `t:${layer.id}:${layer.text}:${layer.font}:${layer.weight}:${layer.sizePt}:${layer.color}:${layer.align}:${layer.tracking}:${layer.x}:${layer.y}:${layer.width}:${layer.height}:${layer.rotation}`).join('|');
}

export function loadSource(url: string) {
  const cached = sources.get(url);
  if (cached) return cached;
  const pending = decodeSource(url);
  sources.set(url, pending);
  void pending.catch(() => sources.delete(url));
  return pending;
}

async function decodeSource(url: string): Promise<CanvasImageSource> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new globalThis.Image();
    element.crossOrigin = 'anonymous';
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('Không đọc được ảnh của lớp thiết kế.'));
    element.src = url;
  });
  if (typeof createImageBitmap !== 'function') return image;
  try { return await createImageBitmap(image); } catch { return image; }
}

// Resolves to a canvas holding every visible layer laid out inside the print zone.
export async function composeLayers(layers: Layer[], options: CompositeOptions): Promise<Surface> {
  const width = Math.max(1, Math.round(options.width));
  const height = Math.max(1, Math.round(options.height));
  const canvas: Surface = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), {width, height});
  const context = canvas.getContext('2d') as (OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null);
  if (!context) throw new Error('Trình duyệt không hỗ trợ Canvas 2D.');
  context.clearRect(0, 0, width, height);
  for (const layer of layers) {
    if (layer.visible === false) continue;
    const boxWidth = Math.max(1, layer.width * width);
    const boxHeight = Math.max(1, layer.height * height);
    context.save();
    context.translate((layer.x + layer.width / 2) * width, (layer.y + layer.height / 2) * height);
    context.rotate(layer.rotation * Math.PI / 180);
    if (layer.type === 'image') {
      if (layer.src) {
        try {
          const image = await loadSource(layer.src);
          const fit = typeof options.imageFit === 'object' ? options.imageFit[layer.id] : options.imageFit;
          let drawWidth = boxWidth, drawHeight = boxHeight;
          if (fit === 'contain') {
            const source = image as HTMLImageElement | ImageBitmap;
            const sourceWidth = 'naturalWidth' in source ? source.naturalWidth : source.width;
            const sourceHeight = 'naturalHeight' in source ? source.naturalHeight : source.height;
            if (sourceWidth > 0 && sourceHeight > 0) {
              const scale = Math.min(boxWidth / sourceWidth, boxHeight / sourceHeight);
              drawWidth = sourceWidth * scale;
              drawHeight = sourceHeight * scale;
            }
          }
          context.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
        }
        catch (cause) {
          // Outside strict mode a broken source keeps the other layers visible.
          if (options.strict) throw cause instanceof Error ? cause : new Error(`Không đọc được ảnh của lớp “${layer.name}”.`);
        }
      }
    } else {
      // The editor stage clips a text layer to its own box through overflow:hidden on .pod-layer-text, and
      // drawTextLayer only fits the lines across the box, never down it. Clipping here keeps a stack of lines
      // taller than the box, or a point size taller than one line of it, inside the frame the user approved.
      context.beginPath();
      context.rect(-boxWidth / 2, -boxHeight / 2, boxWidth, boxHeight);
      context.clip();
      drawTextLayer(context, layer, boxWidth, boxHeight, textPixelSize(layer, height, options.zoneHeightMm));
    }
    context.restore();
  }
  return canvas;
}

export async function composeBlob(layers: Layer[], options: CompositeOptions) {
  const canvas = await composeLayers(layers, options);
  const blob = 'convertToBlob' in canvas
    ? await canvas.convertToBlob({type: 'image/png'})
    : await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Không tạo được PNG.')), 'image/png'));
  return options.printDpi === undefined ? blob : withPngPrintDensity(blob, options.printDpi);
}

export async function composeObjectUrl(layers: Layer[], options: CompositeOptions) {
  return URL.createObjectURL(await composeBlob(layers, options));
}

// Print point size converted to pixels through the physical height of the print zone.
export function textPixelSize(layer: TextLayer, zoneHeightPx: number, zoneHeightMm: number) {
  return Math.max(1, layer.sizePt * PT_TO_MM / Math.max(1, zoneHeightMm) * zoneHeightPx);
}

export async function ensureFontsReady(layers: Layer[]) {
  if (typeof document === 'undefined' || !document.fonts) return;
  await Promise.all(layers.filter((layer): layer is TextLayer => layer.type === 'text').map((layer) => {
    const family = normalizeFont(layer.font);
    return document.fonts.load(`${normalizeWeight(family, layer.weight)} 64px ${fontStack(family)}`, layer.text || 'A').catch(() => undefined);
  }));
}

export function drawTextLayer(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, layer: TextLayer, boxWidth: number, boxHeight: number, size: number) {
  const lines = (layer.text || '').split('\n');
  context.fillStyle = layer.color;
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  const spacing = size * (layer.tracking || 0) / 100;
  const widths = textLineWidths(layer, size, context);
  const scale = textFitScale(widths, boxWidth);
  const lineHeight = size * 1.18 * scale;
  const top = -(lines.length - 1) * lineHeight / 2;
  // The stage centers the block of lines in the box and aligns each line inside that block, so the box edge
  // anchors nothing and a single line lands in the middle whatever its alignment.
  const blockWidth = Math.max(...widths, 0) * scale;
  // Drawn with the tracking it was measured with: textLineWidths leaves the context it measured on clean, so the
  // spacing has to reach the context again before the first line or the glyphs would land inside a width they never
  // filled.
  applyTracking(context, spacing);
  for (const [index, line] of lines.entries()) {
    const lineWidth = widths[index] * scale;
    const y = top + index * lineHeight;
    context.save();
    context.translate(textLineOffset(lineWidth, blockWidth, layer.align), y);
    context.scale(scale, scale);
    drawTrackedLine(context, line, spacing);
    context.restore();
  }
  resetTracking(context);
}

// A line reaches the canvas whole wherever the canvas spaces the glyphs itself, so the browser shapes it the way the
// stage does: the letters of a joined script stay connected, a combining mark stays on the letter it belongs to and an
// emoji built from several code points stays one glyph. Drawing the code points one at a time broke all three, and no
// font setting turns that shaping off. A canvas that cannot space the glyphs falls back to drawing whole grapheme
// clusters, which at least keeps a mark and an emoji together.
function drawTrackedLine(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, line: string, spacing: number) {
  if (tracksWholeLine(context, spacing)) { context.fillText(line, 0, 0); return; }
  let cursor = 0;
  for (const cluster of graphemes(line)) {
    context.fillText(cluster, cursor, 0);
    cursor += context.measureText(cluster).width + spacing;
  }
}

function tracksWholeLine(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, spacing: number) {
  return !spacing || 'letterSpacing' in context;
}

// The tracking of a layer belongs to that layer alone, and the measuring context outlives every one of them.
function applyTracking(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, spacing: number) {
  if ('letterSpacing' in context) (context as CanvasRenderingContext2D).letterSpacing = `${spacing}px`;
}

function resetTracking(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D) {
  applyTracking(context, 0);
}

function graphemes(line: string) {
  if (segmenter === undefined) segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  return segmenter ? Array.from(segmenter.segment(line), (part) => part.segment) : [...line];
}

// Widths of every line of a text layer at a font size, measured with the glyphs the browser will draw. Passing the
// drawing context measures on it, so the compositor reads the same widths it is about to paint.
export function textLineWidths(layer: TextLayer, size: number, context = measuringContext()) {
  const lines = (layer.text || '').split('\n');
  const family = normalizeFont(layer.font);
  const spacing = size * (layer.tracking || 0) / 100;
  // Without a canvas nothing can measure a glyph, so the lines fall back to the estimate the stage used before.
  if (!context) return lines.map((line) => graphemes(line).length * (ESTIMATED_EM * size + spacing) - spacing);
  context.font = `${normalizeWeight(family, layer.weight)} ${size}px ${fontStack(family)}`;
  applyTracking(context, spacing);
  const widths = lines.map((line) => measureTracked(context, line, spacing));
  resetTracking(context);
  return widths;
}

// How much a block of text must shrink to fit across its box. The stage and the compositor both fit a text layer this
// way, so a line the user sized on the stage keeps that size in the exported image.
export function textFitScale(lineWidths: number[], boxWidth: number) {
  return Math.min(1, boxWidth / Math.max(1, Math.max(...lineWidths, 1)));
}

// Width of the widest line of a text layer as a multiple of its own font size, for a stage that sizes its text in
// container units and so never knows the pixel width of the box.
export function textBlockEmWidth(layer: TextLayer) {
  return Math.max(.01, Math.max(...textLineWidths(layer, MEASURE_SIZE), 0) / MEASURE_SIZE);
}

function measuringContext() {
  if (measureContext !== undefined) return measureContext;
  measureContext = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d')
    : typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d')
    : null;
  return measureContext;
}

// Measured the way the line will be drawn: the canvas that spaces the glyphs itself reports the tracking inside the
// width, and the fallback adds it between the clusters it draws one at a time.
function measureTracked(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, line: string, spacing: number) {
  if (tracksWholeLine(context, spacing)) return context.measureText(line).width;
  const clusters = graphemes(line);
  return clusters.reduce((total, cluster) => total + context.measureText(cluster).width, 0) + spacing * Math.max(0, clusters.length - 1);
}
