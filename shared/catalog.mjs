import { colorChangesInk, constrainSurfacePlacement, fitLayerToSurfaces, getPrintableRect, layerDrawsInk, layersForColor, layoutDrawsInk, resolveLayoutArtwork, resolvePrintSurface, resolvePrintSurfaces } from './print-layout.mjs';
import { isAllowedFont, normalizeWeight } from './fonts.mjs';
import { assertCatalogTextRasterBudget } from './text-raster-budget.mjs';
import { NEW_PRODUCT_PROFILES, PRODUCT_KINDS, WRAP_PRODUCT_KINDS } from './product-kinds.mjs';
import {createCalendarSurfaces, createCalendarLayers} from './calendar.mjs';

const PRODUCT_KIND_SET = new Set(PRODUCT_KINDS);
const WRAP_PRODUCT_KIND_SET = new Set(WRAP_PRODUCT_KINDS);
const NONPRINTABLE_BACK_KINDS = new Set(['mousepad', 'doormat', 'canvas', 'pet-food-mat', 'garden-kneeling-pad', 'saddle-cover', 'bath-mat', 'yoga-mat', 'picnic-blanket', 'sleep-mask', 'slide-sandals', 'wall-clock']);
const STATUS_VALUES = new Set(['draft', 'ready', 'archived']);
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const PRODUCT_TITLE_LIMIT = 240;
const SHOPIFY_OPTION_LABEL_LIMIT = 255;
export const PRINT_PANEL_LIMITS = Object.freeze({perView: 2, total: 4, calendarPages: 13});
const DEFAULT_PLACEMENT = Object.freeze({ x: .2, y: .2, width: .6, height: .6, rotation: 0 });
const MUG_PLACEMENT = Object.freeze({ x: .1, y: .2, width: .3, height: .6, rotation: 0 });

const TYPE_DEFAULTS = Object.freeze({
  tshirt: { title: 'Áo thun cơ bản', material: 'Vải dệt kim', price: 29, sizes: ['S', 'M', 'L', 'XL'], surface: [300, 400], views: ['front', 'back'], sizeLabel: 'Size' },
  sweatshirt: { title: 'Sweatshirt cơ bản', material: 'Vải nỉ', price: 39, sizes: ['S', 'M', 'L', 'XL'], surface: [300, 350], views: ['front', 'back'], sizeLabel: 'Size' },
  hoodie: { title: 'Hoodie cơ bản', material: 'Vải nỉ', price: 49, sizes: ['S', 'M', 'L', 'XL'], surface: [300, 300], views: ['front', 'back'], sizeLabel: 'Size' },
  mug: { title: 'Cốc cơ bản', material: 'Gốm', price: 19, sizes: ['11 oz'], surface: [220, 95], views: ['front', 'back'], sizeLabel: 'Dung tích', wrap: true },
  tote: { title: 'Tote cơ bản', material: 'Vải canvas', price: 24, sizes: ['One size'], surface: [300, 320], views: ['front', 'back'], sizeLabel: 'Tùy chọn' },
  poster: { title: 'Poster cơ bản', material: 'Giấy', price: 19, sizes: ['A3'], surface: [297, 420], views: ['front'], sizeLabel: 'Kích thước' },
  ...NEW_PRODUCT_PROFILES,
});

const DEFAULT_COLORS = Object.freeze([
  { id: 'white', name: 'Trắng', hex: '#ffffff', code: 'WH' },
  { id: 'black', name: 'Đen', hex: '#1d1d1f', code: 'BK' },
  { id: 'navy', name: 'Xanh navy', hex: '#24314b', code: 'NV' },
]);

function clone(value) {
  return structuredClone(value);
}

function fail(message) {
  throw new Error(message);
}

function assertId(value, field) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) fail(`Invalid ${field}`);
}

function assertText(value, field, max = Infinity) {
  if (typeof value !== 'string' || !value.trim()) fail(`Invalid ${field}`);
  // UTF-16 budgets match the local API and conservatively fit Shopify's character limits.
  if (value.length > max) fail(`${field} must be at most ${max} characters`);
}

function shortenGeneratedLabel(value, max) {
  if (value.length <= max) return value;
  let result = '';
  for (const {segment} of new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(value)) {
    if (result.length + segment.length > max - 1) break;
    result += segment;
  }
  return `${result}…`;
}

export function duplicateProductTitle(title) {
  return `${shortenGeneratedLabel(title, PRODUCT_TITLE_LIMIT - ' (bản sao)'.length)} (bản sao)`;
}

function generatedProductTitle(designTitle, typeTitle) {
  const combined = `${designTitle} - ${typeTitle}`;
  if (combined.length <= PRODUCT_TITLE_LIMIT) return combined;
  const budget = PRODUCT_TITLE_LIMIT - 3;
  let designBudget = Math.min(designTitle.length, Math.floor(budget / 2));
  const typeBudget = Math.min(typeTitle.length, budget - designBudget);
  designBudget = Math.min(designTitle.length, budget - typeBudget);
  return `${shortenGeneratedLabel(designTitle, designBudget)} - ${shortenGeneratedLabel(typeTitle, typeBudget)}`;
}

function assertMoney(value, field, { nullable = false } = {}) {
  if (nullable && value === null) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(`Invalid ${field}`);
}

function variantId(productId, colorId, sizeId) {
  const candidate = `${productId}:${colorId}:${sizeId}`;
  return candidate.length <= 128
    ? candidate
    : `${productId.slice(0, 64)}:${stableSuffix(productId)}:${stableSuffix(colorId)}:${stableSuffix(sizeId)}`;
}

function skuDigest(value) {
  // Synchronous UTF-8 SHA-256 keeps catalog creation identical in the browser and server.
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const bytes = new TextEncoder().encode(value), data = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  data.set(bytes); data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(data.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(data.length - 4, bytes.length * 8);
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const words = new Uint32Array(64), rotate = (value, bits) => (value >>> bits) | (value << (32 - bits));
  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const before = words[i - 15], last = words[i - 2];
      const sigma0 = rotate(before, 7) ^ rotate(before, 18) ^ (before >>> 3);
      const sigma1 = rotate(last, 17) ^ rotate(last, 19) ^ (last >>> 10);
      words[i] = (words[i - 16] + sigma0 + words[i - 7] + sigma1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const first = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + constants[i] + words[i]) >>> 0;
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + first) >>> 0; d = c; c = b; b = a; a = (first + second) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => {hash[i] = (hash[i] + value) >>> 0;});
  }
  return Array.from(hash, value => value.toString(16).padStart(8, '0')).join('').toUpperCase();
}

export function variantSku(productId, typeId, colorCode, sizeId) {
  const candidate = `${productId}-${typeId}-${colorCode}-${sizeId}`.replace(/[^A-Za-z0-9._:-]+/g, '-').toUpperCase();
  if (candidate.length <= 255) return candidate;
  // Hash the unsanitized tuple so hidden ID tails and normalized punctuation remain distinct.
  return `${candidate.slice(0, 190)}-${skuDigest(JSON.stringify([productId, typeId, colorCode, sizeId]))}`;
}

function assertPlacement(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`Invalid ${field}`);
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key])) fail(`Invalid ${field}.${key}`);
  }
  if (value.width <= 0 || value.height <= 0 || value.width > 1 || value.height > 1) fail(`Invalid ${field} size`);
  if (Math.abs(value.rotation) > 3600) fail(`Invalid ${field}.rotation`);
}

function assertPlacementOnSurface(placement, surface, field) {
  assertPlacement(placement, field);
  const rect = getPrintableRect(surface);
  if (rect.width <= 0 || rect.height <= 0) fail(`Invalid ${field} printable area`);
  const radians = placement.rotation * Math.PI / 180;
  const aspect = surface.widthMm / surface.heightMm;
  const boundWidth = Math.abs(placement.width * Math.cos(radians)) + Math.abs(placement.height * Math.sin(radians)) / aspect;
  const boundHeight = Math.abs(placement.width * Math.sin(radians)) * aspect + Math.abs(placement.height * Math.cos(radians));
  const centerX = placement.x + placement.width / 2;
  const centerY = placement.y + placement.height / 2;
  if (centerX - boundWidth / 2 < rect.x - 2e-6 || centerY - boundHeight / 2 < rect.y - 2e-6 ||
      centerX + boundWidth / 2 > rect.x + rect.width + 2e-6 || centerY + boundHeight / 2 > rect.y + rect.height + 2e-6) {
    fail(`${field} must stay inside the printable area`);
  }
}

const LAYER_ALIGNS = new Set(['left', 'center', 'right']);
// A source the compositor may hand to an <img>: one that stays on the origin of the app, or carries its bytes with
// it. Anything naming a scheme of its own reaches off the machine, and a protocol relative path reaches another
// host while looking like a path, so both are refused before a saved layout can make the renderer fetch them.
const LAYER_SOURCE_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const LAYER_DATA_SOURCE = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/;
const BASE64_BYTES = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function assertLayerSource(value, field) {
  if (typeof value !== 'string' || value.length > 5e6) fail(`Invalid ${field}`);
  // An image layer without a source draws nothing, which is how a stack keeps a slot the user has not filled yet.
  if (!value) return;
  const source = value.trim();
  if (/^data:/i.test(source)) {
    const encoded = LAYER_DATA_SOURCE.exec(value)?.[1]?.replace(/\s/g, '');
    if (!encoded || !BASE64_BYTES.test(encoded)) fail(`${field} must use a portable PNG, JPEG or WebP base64 source`);
    return;
  }
  if (source.startsWith('//') || LAYER_SOURCE_SCHEME.test(source)) fail(`${field} must stay on the origin of the app`);
  if (source !== value || /[\\\x00-\x1f\x7f]/.test(source)) fail(`${field} must use a normalized packaged image path`);
  try {
    const rawPath = source.split(/[?#]/, 1)[0];
    const decodedPath = decodeURIComponent(rawPath);
    if (/[\\\x00-\x1f\x7f]/.test(decodedPath) || decodedPath.startsWith('//')
      || /%[0-9a-f]{2}/i.test(decodedPath) || decodedPath.split('/').includes('..')) fail(`${field} must use a traversal-free packaged image path`);
    const base = new URL('http://pod-static.invalid/');
    const parsed = new URL(source, base);
    if (parsed.origin !== base.origin || parsed.username || parsed.password) fail(`${field} must stay on the origin of the app`);
    const pathname = decodeURIComponent(parsed.pathname);
    if (/^\/api(?:\/|$)/.test(pathname) || (/^\/assets(?:\/|$)/.test(pathname) && !/^\/assets\/[A-Za-z0-9._-]+$/.test(source))) {
      fail(`${field} must use a local asset or packaged image path`);
    }
  } catch { fail(`${field} must use a normalized traversal-free packaged image path`); }
}

// The stack the compositor draws, checked field by field before it is stored. Every key here decides pixels, so a
// stack that reaches the renderer malformed either throws in the middle of a draw or silently drops what the user
// laid out. A count alone is not a stack: the renderer indexes the list and reads the keys of each entry.
function assertLayers(layers, field) {
  if (!Array.isArray(layers)) fail(`Invalid ${field}`);
  if (layers.length > 200) fail(`Too many ${field}`);
  const ids = new Set();
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) fail(`Invalid ${field} entry`);
    assertId(layer.id, `${field} id`);
    if (ids.has(layer.id)) fail(`${field} ids must be unique`);
    ids.add(layer.id);
    if (layer.name != null && (typeof layer.name !== 'string' || layer.name.length > 240)) fail(`Invalid ${field} name`);
    for (const flag of ['visible', 'locked']) {
      if (layer[flag] != null && typeof layer[flag] !== 'boolean') fail(`Invalid ${field} ${flag} flag`);
    }
    assertPlacement(layer, `${field} placement`);
    if (layer.type === 'image') {
      assertLayerSource(layer.src, `${field} source`);
      if (layer.designId != null) assertId(layer.designId, `${field} design id`);
    } else if (layer.type === 'text') {
      if (layer.autoContrast != null && typeof layer.autoContrast !== 'boolean') fail(`Invalid ${field} autoContrast flag`);
      if (typeof layer.text !== 'string' || layer.text.length > 5000) fail(`Invalid ${field} text`);
      if (!isAllowedFont(layer.font)) fail(`Invalid ${field} font: use a bundled font family`);
      if (layer.weight !== normalizeWeight(layer.font, layer.weight)) fail(`Invalid ${field} weight for its font family`);
      if (typeof layer.sizePt !== 'number' || !Number.isFinite(layer.sizePt) || layer.sizePt <= 0 || layer.sizePt > 5000) fail(`Invalid ${field} size`);
      if (typeof layer.color !== 'string' || !HEX_COLOR.test(layer.color)) fail(`Invalid ${field} color`);
      if (!LAYER_ALIGNS.has(layer.align)) fail(`Invalid ${field} alignment`);
      if (layer.tracking != null && (typeof layer.tracking !== 'number' || !Number.isFinite(layer.tracking) || Math.abs(layer.tracking) > 1000)) fail(`Invalid ${field} tracking`);
    } else {
      fail(`Invalid ${field} type`);
    }
  }
}

function defaultSurfaces(kind, defaults) {
  const dimensions = defaults.surface;
  if(kind==='calendar')return createCalendarSurfaces();
  if (kind === 'slide-sandals') return ['left', 'right'].map((side, index) => {
    const [left, right] = index ? [.62, .86] : [.14, .38];
    return {
      id: side + '-strap', name: index ? 'Quai phải' : 'Quai trái', kind: 'flat', views: ['front'],
      widthMm: dimensions[0], heightMm: dimensions[1], dpi: 300, safeInsetMm: 3, handleGapMm: 0,
      quad: [{x:left,y:.29},{x:right,y:.29},{x:right,y:.43},{x:left,y:.43}],
    };
  });
  if(kind==='backpack')return [
    {id:'main-panel',name:'Panel chính',kind:'flat',widthMm:200,heightMm:220,dpi:300,safeInsetMm:5,handleGapMm:0,views:['front'],quad:[{x:.33,y:.31},{x:.67,y:.31},{x:.69,y:.58},{x:.31,y:.58}]},
    {id:'front-pocket',name:'Túi ngoài',kind:'flat',widthMm:200,heightMm:110,dpi:300,safeInsetMm:5,handleGapMm:0,views:['front'],quad:[{x:.30,y:.67},{x:.70,y:.67},{x:.70,y:.84},{x:.30,y:.84}]},
  ];
  if (WRAP_PRODUCT_KIND_SET.has(kind)) {
    return [{
      id: 'wrap', name: 'Quanh thân', kind: 'wrap', widthMm: dimensions[0], heightMm: dimensions[1],
      dpi: 300, safeInsetMm: 5, handleGapMm: kind === 'mug' ? 20 : 0, views: ['front', 'back'],
    }];
  }
  return defaults.views.map(view => ({
    id: view, name: view === 'front' ? 'Mặt trước' : 'Mặt sau', kind: 'flat',
    widthMm: dimensions[0], heightMm: dimensions[1], dpi: defaults.dpi || 300, safeInsetMm: 5,
    handleGapMm: 0, views: [view],
  }));
}

// Layer compositing changed what a stored layout renders, so a mockup recipe carries the compositor that drew it.
// layers-v5 hands a whole line to the canvas with the tracking the stage spaces it by, so the browser shapes the line
// the way the stage does and kerning, ligatures and joined scripts reach the print. Every release before layers-v4
// drew the code points one at a time, which placed the glyphs of a line differently wherever the line holds more than
// one, and layers-v4 itself dropped the tracking on the way to the canvas.
// layers-v6 composites every visible print surface. Earlier recipes that contain ink on an additional panel
// need a new image; single-panel recipes and blank additional panels keep their existing approved pixels.
export const MOCKUP_COMPOSITOR = 'layers-v6';

// The mug renderer used to curve only the horizontal coordinate. cylinder-v2 also bends horizontal rings vertically,
// so every mug recipe records which projection drew its approved pixels. Other product kinds never enter this branch;
// normalizing them to the current value keeps this mug-only change from retiring their approvals.
export const MOCKUP_PROJECTION = 'cylinder-v2';
const LEGACY_MUG_PROJECTION = 'cylinder-v1';

export function mockupProjection(product, projection) {
  const kind = product?.catalog?.typeSnapshot?.templateKind || product?.kind;
  return kind === 'mug' ? projection || LEGACY_MUG_PROJECTION : MOCKUP_PROJECTION;
}

// These earlier releases changed only how they draw text: layers-v2 clipped the glyphs that layers-v1
// painted outside the box, layers-v3 centers the block of lines the way the stage does, layers-v4 shapes a line whole
// and layers-v5 tracks it. The image branch has drawn the same rectangle throughout, so a stack of images alone
// renders the same pixels under any of them. A release that changes how an image is drawn drops its predecessors.
const TEXT_ONLY_COMPOSITORS = new Set(['layers-v2', 'layers-v3', 'layers-v4', 'layers-v5']);

// layers-v1 draws an image through the same branch, but it spans two changes to the source that branch reads which
// shipped without a version of their own: f17c1e9 gave the base image layer the artwork of the selected color, and
// 546cb5a let a blank entry clear it. A recipe recorded under layers-v1 therefore drew whatever the layer held, which
// is the image the renderer draws today wherever the artwork of the color changes no ink on that layer.
const PRE_OVERRIDE_COMPOSITOR = 'layers-v1';

// flat-v1 names the renderer that drew a recipe before the compositor existed. It read no layer at all and drew the
// artwork the layout resolves for the color, which is what the renderer still draws for a layout without layers. Once
// a layout carries layers the compositor draws those and never that artwork, so what flat-v1 put on the product
// survives only where the stack draws that same artwork in that same rectangle, or draws nothing the layout also
// resolves nothing for.
const FLAT_COMPOSITOR = 'flat-v1';

// The release before whole-line shaping. It drew the block of lines where this one draws it, so a line the shaping
// cannot move renders the same under both.
const PRE_SHAPING_COMPOSITOR = 'layers-v3';

// The release before that anchored a left or right aligned line to the edge of its box instead of centering the block
// of lines. A centered line it put at the same offset, -lineWidth / 2, which is where textLineOffset still puts one.
const PRE_BLOCK_COMPOSITOR = 'layers-v2';

// The release that shaped a line whole but handed it to the canvas with the tracking cleared, so the glyphs of a
// tracked line landed tight inside the width measured with that tracking. An untracked line reached the canvas the
// way it does now.
const PRE_TRACKING_COMPOSITOR = 'layers-v4';

// That renderer reached the second artwork of an opposed wrap inside the branch it entered only for a resolved
// artwork, so a layout that names one without the other stayed plain under it. The renderer enters that branch for
// the second artwork on its own now and paints it.
function drawsTheSameSecondArtwork(layout, surface, colorId) {
  if (surface?.kind !== 'wrap' || layout.mode !== 'opposed' || !layout.secondaryArtworkUrl) return true;
  return !!resolveLayoutArtwork(layout, colorId);
}

// The width the flat renderer refuses to draw below. Its placement floor is the only bound the compositor does not
// share, so a layer thinner than it reached the two renderers as two different rectangles.
const FLAT_PLACEMENT_FLOOR = .02;

// Every other product draws both paths into the one canvas renderCatalogArtwork sizes, so the layered stack lands on
// it pixel for pixel. A poster has no such canvas: flat-v1 drew the source straight onto the paper, where the layered
// path rasterizes the zone at a 1200px edge first and enlarges that canvas onto the same paper. The detail that
// second resampling pass costs is in the approved WebP, so a poster recipe is not the same image under both.
const RESAMPLED_KINDS = new Set(['poster']);

function drawsTheSameFlatArtwork(layouts, surface, colorId, kind) {
  return layouts.every(layout => drawsTheSameStack(layout, surface, colorId, kind)
    && drawsTheSameSecondArtwork(layout, surface, colorId));
}

function drawsTheSameStack(layout, surface, colorId, kind) {
  if (!layout.layers?.length) return true;
  const ink = layersForColor(layout, colorId).filter(layerDrawsInk);
  // A stack that puts no ink on the product leaves the surface plain where flat-v1 painted the artwork the layout
  // still holds, so only a layout that resolves none renders the same under both.
  if (!ink.length) return !resolveLayoutArtwork(layout, colorId);
  // layoutWithLayers keeps the base image layer and the flat fields of the layout in step, so a stack whose only ink
  // is that layer handed the flat renderer the image and the rectangle the compositor draws now. The flat renderer
  // bounded that rectangle on the way to the canvas and the compositor does not, so it drew the same pixels only
  // where those bounds left the rectangle alone.
  // A stack that draws leaves the flat path behind, so a renderer that resamples the drawing twice no longer holds
  // the pixels the recipe was approved with however well the rectangle matches.
  if (RESAMPLED_KINDS.has(kind)) return false;
  const [layer] = ink;
  return ink.length === 1 && layer.type === 'image' && layer.src === resolveLayoutArtwork(layout, colorId)
    && !repeatsTheArtwork(layout, surface) && drawsTheSameRectangle(layer, layout.placement, surface);
}

// An opposed wrap without a second artwork drew the flat image once more half a turn away, where the compositor
// repeats the whole composited zone across the seam instead.
function repeatsTheArtwork(layout, surface) {
  return surface?.kind === 'wrap' && layout.mode === 'opposed' && !layout.secondaryArtworkUrl;
}

function drawsTheSameRectangle(layer, placement, surface) {
  if (!placement || !surface) return false;
  if (placement.width < FLAT_PLACEMENT_FLOOR || placement.height < FLAT_PLACEMENT_FLOOR) return false;
  return samePlacement(layer, placement) && samePlacement(constrainSurfacePlacement(placement, surface), placement);
}

// A rotation the renderers normalize differently turns the same rectangle by the same angle, so only the turn counts.
function samePlacement(a, b) {
  const turn = value => ((Number(value) || 0) % 360 + 360) % 360;
  return ['x', 'y', 'width', 'height'].every(key => Math.abs((Number(a[key]) || 0) - (Number(b[key]) || 0)) < 1e-6)
    && Math.abs(turn(a.rotation) - turn(b.rotation)) < 1e-6;
}

// flat-v1 reaches neither of these: it is answered on its own above.
function drawsTheSameImage(recorded, layouts, colorId) {
  if (TEXT_ONLY_COMPOSITORS.has(recorded)) return true;
  return recorded === PRE_OVERRIDE_COMPOSITOR && !layouts.some(layout => colorChangesInk(layout, colorId));
}

// Shaping a line whole moves the glyphs of a line that has more than one of them: a pair the font kerns closes up, a
// pair it joins becomes one glyph and a mark lands on its letter. A line of a single code point has no such pair, and
// without tracking the canvas spaces nothing after it, so layers-v3 drew that line exactly where this release draws
// it. Every release before layers-v3 also moved the block of lines itself, which shifts a line of any length, so only
// layers-v3 keeps a recipe whose text this change cannot reach.
function drawsTheSameText(recorded, drawn) {
  if (recorded === MOCKUP_COMPOSITOR || recorded === 'layers-v5') return true;
  const text = drawn.filter(layer => layer.type === 'text');
  if (!text.length) return true;
  if (recorded === PRE_TRACKING_COMPOSITOR) return text.every(layer => !layer.tracking);
  if (recorded === PRE_SHAPING_COMPOSITOR) return text.every(shapesTheSameLine);
  // layers-v2 moved only the lines it did not center, so a centered line the shaping cannot move it drew here too.
  return recorded === PRE_BLOCK_COMPOSITOR && text.every(layer => layer.align === 'center' && shapesTheSameLine(layer));
}

// Tracking reaches the canvas here and lands after the last glyph too, the way the stage spaces it, so a tracked line
// is drawn and measured differently than layers-v3 did however few glyphs it holds.
function shapesTheSameLine(layer) {
  if (layer.tracking) return false;
  return String(layer.text ?? '').split('\n').every(line => [...line].length <= 1);
}

// Calendar recipes draw one page; other recipes draw every panel visible in their photo view.
export function mockupCompositor(product, compositor, view, surfaceId) {
  const layouts = product?.catalog?.layouts || [];
  const calendar=product?.catalog?.typeSnapshot?.kind==='calendar';
  const surface = resolvePrintSurface(product?.catalog, view, calendar?surfaceId:undefined);
  const visibleIds=new Set((calendar?(surface?[surface]:[]):resolvePrintSurfaces(product?.catalog,view)).map(item=>item.id));
  // Without a surface the view names nothing the recipe could have rendered, so every layout stays in scope.
  const scoped = surface ? layouts.filter(layout => visibleIds.has(layout.surfaceId)) : layouts;
  // The compositor only draws layers, and only the ones that put ink on the product: it leaves the canvas untouched
  // for a hidden layer, for a blank text and for an image without a source. A recipe whose surface carries no drawing
  // layer was rendered from the flat artwork of the layout, so it holds the same pixels under every compositor and the
  // version it recorded says nothing: reading it would retire an approved mockup that no release has changed.
  const colorId = product?.catalog?.selectedColorId;
  const drawn = scoped.flatMap(layout => layersForColor(layout, colorId).filter(layerDrawsInk));
  // A recipe saved before the compositor field carries none, and the layers it drew came from the release before
  // the shared compositor.
  const recorded = compositor || FLAT_COMPOSITOR;
  // Before layers-v6 only the first panel reached this view. Preserve old files by
  // retiring those recipes when the extra panels contain ink; single-panel pixels
  // and blank extra panels remain compatible with their earlier compositor.
  if (!calendar && recorded !== MOCKUP_COMPOSITOR) {
    const additional = resolvePrintSurfaces(product?.catalog, view).slice(1);
    if (additional.some(panel => {
      const layout=layouts.find(item=>item.surfaceId===panel.id);
      return layoutDrawsInk(layout,panel,colorId);
    })) return recorded;
  }
  // renderProductMockup draws a catalog product as its template kind, so that is the renderer the recipe went through.
  const kind = product?.catalog?.typeSnapshot?.templateKind || product?.kind;
  if (recorded === FLAT_COMPOSITOR) return drawsTheSameFlatArtwork(scoped, surface, colorId, kind) ? MOCKUP_COMPOSITOR : FLAT_COMPOSITOR;
  if (!drawn.length) return MOCKUP_COMPOSITOR;
  // A recipe holds the pixels it was approved with wherever the recorded version drew every layer of its stack the way
  // this one does, so the version it recorded says nothing about the image and must not retire it.
  if (drawsTheSameImage(recorded, scoped, colorId) && drawsTheSameText(recorded, drawn)) return MOCKUP_COMPOSITOR;
  return recorded;
}

function upcomingCalendarYear(now) {
  // New calendars target the next UTC year; saved and explicitly selected years stay unchanged.
  return new Date(now).getUTCFullYear() + 1;
}

export function createProductType(kind, id, title) {
  if (!PRODUCT_KIND_SET.has(kind)) fail('Invalid product kind');
  const defaults = TYPE_DEFAULTS[kind];
  const now = new Date().toISOString();
  const typeId = id || `${kind}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
  const colors = clone(DEFAULT_COLORS);
  const sizes = defaults.sizes.map((name, index) => ({
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `option-${index + 1}`,
    name, cost: null, price: defaults.price,
  }));
  return {
    id: typeId, title: title || defaults.title, kind,
    description: NEW_PRODUCT_PROFILES[kind] ? 'Thông số và giá mặc định chỉ mang tính minh họa, có thể chỉnh sửa; chưa được nhà cung cấp xác nhận.' : '',
    material: defaults.material,
    status: 'ready', revision: 1, createdAt: now, updatedAt: now, currency: 'USD',
    sizeLabel: defaults.sizeLabel || 'Size',
    colors, sizes,
    combinations: colors.flatMap(color => sizes.map(size => ({ colorId: color.id, sizeId: size.id, enabled: true }))),
    surfaces: defaultSurfaces(kind, defaults), templateKind: kind,
    templateRevision: 'native-alpha-v4', ...(kind === 'pet-bowl' ? {templateAssetRevision: 'pet-bowl-r2'} : {}), defaultBackground: '#e8e6e2',
    ...(kind==='calendar'?{calendarYear:upcomingCalendarYear(now)}:{}),
  };
}

function duplicateEnabledOptionLabel(type) {
  for (const [field, key] of [['colors', 'colorId'], ['sizes', 'sizeId']]) {
    const enabledIds = new Set(type.combinations.filter(combination => combination.enabled).map(combination => combination[key]));
    const labels = new Set();
    for (const option of type[field].filter(option => enabledIds.has(option.id))) {
      const label = option.name.trim();
      if (labels.has(label)) return field === 'colors' ? 'color' : 'size';
      labels.add(label);
    }
  }
  return null;
}

function legacyTypeNeedsDraft(type) {
  return type.title.length > PRODUCT_TITLE_LIMIT || type.sizeLabel.length > SHOPIFY_OPTION_LABEL_LIMIT
    || [...type.colors, ...type.sizes].some(option => option.name.length > SHOPIFY_OPTION_LABEL_LIMIT)
    || duplicateEnabledOptionLabel(type) != null || type.combinations.some(combination => combination.enabled
    && Number((combination.price ?? type.sizes.find(size => size.id === combination.sizeId).price).toFixed(2)) <= 0);
}

function invalidSurfaceResolution(surface) {
  if (!['widthMm', 'heightMm', 'dpi'].every(field => typeof surface?.[field] === 'number' && Number.isFinite(surface[field]) && surface[field] > 0)) return null;
  const width = surface.widthMm * surface.dpi / 25.4;
  const height = surface.heightMm * surface.dpi / 25.4;
  const aspect = surface.widthMm / surface.heightMm;
  const rect = getPrintableRect(surface);
  const printableAspect = (surface.widthMm * rect.width) / (surface.heightMm * rect.height);
  // Mirror the compositor arithmetic, including the smallest storefront raster viewport.
  const scale = Math.min(1, 320 / Math.max(width, height));
  if (![width, height, aspect, printableAspect, scale, width * scale, height * scale].every(value => Number.isFinite(value) && value > 0)) return 'Invalid surface resolution: derived pixel edges, printable aspect and render scale must be finite and positive';
  return null;
}

function printPanelBudgetError(type, requestedViews) {
  if (requestedViews && requestedViews.some(view => !['front', 'back'].includes(view))) return 'Print panel budget: unsupported view';
  if (!Array.isArray(type?.surfaces)) return 'Print panel budget: invalid surface array';
  if (type.surfaces.some(surface => !Array.isArray(surface?.views) || !surface.views.length
    || surface.views.some(view => !['front', 'back'].includes(view)))) return 'Print panel budget: invalid surface views';
  const calendar = type.kind === 'calendar' && type.templateKind === 'calendar';
  if (calendar) return type.surfaces.length > PRINT_PANEL_LIMITS.calendarPages ? 'Print panel budget: calendar has more than thirteen alternative pages' : null;
  if (!requestedViews && type.surfaces.length > PRINT_PANEL_LIMITS.total) return 'Print panel budget: at most four print surfaces are supported';
  for (const view of requestedViews || ['front', 'back']) {
    if (type.surfaces.filter(surface => surface.views.includes(view)).length > PRINT_PANEL_LIMITS.perView) return `Print panel budget: at most two surfaces may share the ${view} view`;
  }
  return null;
}

export function assertPrintPanelBudget(type, requestedViews) {
  const error = printPanelBudgetError(type, requestedViews);
  if (error) throw Object.assign(new Error(error), {status: 400});
}

function invalidTypeRenderingContract(type) {
  if (PRODUCT_KIND_SET.has(type.kind) && PRODUCT_KIND_SET.has(type.templateKind) && type.kind !== type.templateKind) return 'Product kind must match its template kind';
  const panelError = printPanelBudgetError(type);
  if (panelError) return panelError;
  for (const [field, max] of [['description', 50000], ['material', 1000]]) {
    if (type[field] !== undefined && (typeof type[field] !== 'string' || type[field].length > max)) return `Invalid type ${field}: use a string of at most ${max} characters`;
  }
  for (const surface of Array.isArray(type.surfaces) ? type.surfaces : []) {
    const resolutionError = invalidSurfaceResolution(surface);
    if (resolutionError) return resolutionError;
    for (const size of Array.isArray(type.sizes) ? type.sizes : []) {
      const override = size?.surfaceOverrides?.[surface?.id];
      if (override && invalidSurfaceResolution({...surface, ...override})) return 'Invalid size surface override resolution: derived pixel edges, aspect and render scale must be finite and positive';
    }
    if (!surface || surface.zone === undefined) continue;
    if (surface.quad != null) return 'Surface must define either quad or zone, not both';
    const zone = surface.zone;
    if (!Array.isArray(zone) || zone.length !== 4 || zone.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
      || zone[2] - zone[0] < .02 - 1e-12 || zone[3] - zone[1] < .02 - 1e-12) return 'Invalid surface zone: use an ordered normalized rectangle with minimum width and height 0.02';
  }
  return null;
}

function assertSurfaceQuad(quad) {
  if (!Array.isArray(quad) || quad.length !== 4 || quad.some(point => !point
    || typeof point.x !== 'number' || !Number.isFinite(point.x) || point.x < 0 || point.x > 1
    || typeof point.y !== 'number' || !Number.isFinite(point.y) || point.y < 0 || point.y > 1)) fail('Invalid surface quad');
  // Match the compositor's bounds, minimum area and convex winding contract in either orientation.
  let twiceArea = 0;
  const turns = quad.map((a, index) => {
    const b = quad[(index + 1) % 4], c = quad[(index + 2) % 4];
    twiceArea += a.x * b.y - b.x * a.y;
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  if (Math.abs(twiceArea) / 2 < .002 || !(turns.every(turn => turn > 1e-6) || turns.every(turn => turn < -1e-6))) fail('Invalid surface quad');
}

export function assertCatalogLabelLimits(type) {
  const assertLabel = (value, field, max) => {
    if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error(`Invalid ${field}`), {status: 400});
    if (value.length > max) throw Object.assign(new Error(`${field} must be at most ${max} characters`), {status: 400});
  };
  assertLabel(type.title, 'type title', PRODUCT_TITLE_LIMIT);
  assertLabel(type.sizeLabel, 'sizeLabel', SHOPIFY_OPTION_LABEL_LIMIT);
  for (const color of type.colors) assertLabel(color.name, 'color name', SHOPIFY_OPTION_LABEL_LIMIT);
  for (const size of type.sizes) assertLabel(size.name, 'size name', SHOPIFY_OPTION_LABEL_LIMIT);
}

export function validateProductType(type) {
  return validateProductTypeRecord(type);
}

function validateProductTypeRecord(type, skipRenderingContract = false) {
  if (!type || typeof type !== 'object' || Array.isArray(type)) fail('Product type is required');
  assertId(type.id, 'type id');
  // Draft and archived labels preserve historical merchant data; readiness enforces downstream budgets.
  const titleLimit = type.status === 'ready' ? PRODUCT_TITLE_LIMIT : Infinity;
  const optionLimit = type.status === 'ready' ? SHOPIFY_OPTION_LABEL_LIMIT : Infinity;
  assertText(type.title, 'type title', titleLimit);
  if (!PRODUCT_KIND_SET.has(type.kind) || !PRODUCT_KIND_SET.has(type.templateKind)) fail('Invalid product kind');
  if ((type.kind === 'calendar') !== (type.templateKind === 'calendar')) fail('Calendar type and template kind must both select calendar');
  const renderingError = invalidTypeRenderingContract(type);
  if (renderingError && !skipRenderingContract) fail(renderingError);
  if (type.templateRevision !== 'native-alpha-v4' && !(type.kind === 'poster' && type.templateRevision === 'canvas-v1')) fail('Unsupported template revision');
  if (type.templateAssetRevision !== undefined && !(type.templateKind === 'pet-bowl' && type.templateAssetRevision === 'pet-bowl-r2')) fail('Unsupported template asset revision');
  if (!STATUS_VALUES.has(type.status)) fail('Invalid type status');
  if (!Number.isInteger(type.revision) || type.revision < 1) fail('Invalid type revision');
  assertText(type.createdAt, 'createdAt');
  assertText(type.updatedAt, 'updatedAt');
  if (typeof type.currency !== 'string' || !/^[A-Z]{3}$/.test(type.currency)) fail('Invalid type currency');
  assertText(type.sizeLabel, 'sizeLabel', optionLimit);
  if (type.defaultBackground !== undefined && (typeof type.defaultBackground !== 'string' || !HEX_COLOR.test(type.defaultBackground))) fail('Invalid type default background: use a 6-digit hex color');
  if (!Array.isArray(type.colors) || !Array.isArray(type.sizes) || !Array.isArray(type.combinations) || !Array.isArray(type.surfaces)) fail('Invalid type catalog arrays');
  const colorIds = new Set();
  for (const color of type.colors) {
    assertId(color?.id, 'color id');
    if (colorIds.has(color.id)) fail('Color ids must be unique');
    colorIds.add(color.id);
    assertText(color.name, 'color name', optionLimit);
    assertText(color.code, 'color code');
    if (!HEX_COLOR.test(color.hex)) fail('Invalid color hex');
  }
  const sizeIds = new Set();
  for (const size of type.sizes) {
    assertId(size?.id, 'size id');
    if (sizeIds.has(size.id)) fail('Size ids must be unique');
    sizeIds.add(size.id);
    assertText(size.name, 'size name', optionLimit);
    assertMoney(size.cost, 'size cost', { nullable: true });
    assertMoney(size.price, 'size price');
  }
  const combinationIds = new Set();
  for (const combination of type.combinations) {
    if (!colorIds.has(combination?.colorId) || !sizeIds.has(combination?.sizeId)) fail('Combination references an unknown color or size');
    const key = `${combination.colorId}:${combination.sizeId}`;
    if (combinationIds.has(key)) fail('Combinations must be unique');
    combinationIds.add(key);
    if (typeof combination.enabled !== 'boolean') fail('Invalid combination enabled value');
    if (Object.hasOwn(combination, 'cost')) assertMoney(combination.cost, 'combination cost', { nullable: true });
    if (Object.hasOwn(combination, 'price')) assertMoney(combination.price, 'combination price');
  }
  const surfaceIds = new Set();
  const surfaceById = new Map();
  const posterViews = new Set();
  for (const surface of type.surfaces) {
    assertId(surface?.id, 'surface id');
    if (surfaceIds.has(surface.id)) fail('Surface ids must be unique');
    surfaceIds.add(surface.id);
    surfaceById.set(surface.id, surface);
    assertText(surface.name, 'surface name');
    if (!['flat', 'wrap'].includes(surface.kind)) fail('Invalid surface kind');
    for (const field of ['widthMm', 'heightMm', 'dpi']) {
      if (typeof surface[field] !== 'number' || !Number.isFinite(surface[field]) || surface[field] <= 0) fail(`Invalid surface ${field}`);
    }
    for (const field of ['safeInsetMm', 'handleGapMm']) {
      if (typeof surface[field] !== 'number' || !Number.isFinite(surface[field]) || surface[field] < 0) fail(`Invalid surface ${field}`);
    }
    if (!Array.isArray(surface.views) || !surface.views.length || surface.views.some(view => !['front', 'back'].includes(view))) fail('Invalid surface views');
    if (surface.views.includes('back') && (NONPRINTABLE_BACK_KINDS.has(type.kind) || NONPRINTABLE_BACK_KINDS.has(type.templateKind))) fail('Back print surfaces are unsupported for this template');
    // The editor has an explicit surface selector and the compositor renders all visible panels.
    // Multiple surfaces may share a view, while a single surface must not repeat its view entries.
    if (new Set(surface.views).size !== surface.views.length) fail('Surface views must be unique');
    // Poster export renders one canvas per view; it has no photo panel compositor.
    if (type.kind === 'poster' || type.templateKind === 'poster') {
      for (const view of surface.views) {
        if (posterViews.has(view)) fail('Poster views must belong to one print surface');
        posterViews.add(view);
      }
    }
    const horizontalInset = surface.safeInsetMm + (surface.kind === 'wrap' ? surface.handleGapMm / 2 : 0);
    if (horizontalInset * 2 >= surface.widthMm || surface.safeInsetMm * 2 >= surface.heightMm) fail('Surface safe area must have positive dimensions');
    if (surface.quad != null) assertSurfaceQuad(surface.quad);

  }
  for (const size of type.sizes) {
    if (size.surfaceOverrides == null) continue;
    if (!size.surfaceOverrides || typeof size.surfaceOverrides !== 'object' || Array.isArray(size.surfaceOverrides)) fail('Invalid size surface overrides');
    for (const [surfaceId, override] of Object.entries(size.surfaceOverrides)) {
      const surface = surfaceById.get(surfaceId);
      if (!surface || !override || typeof override !== 'object' || Array.isArray(override)) fail('Size override references an unknown surface');
      if (Object.keys(override).some(field => !['widthMm', 'heightMm'].includes(field))) fail('Size surface overrides may contain dimensions only');
      for (const field of ['widthMm', 'heightMm']) {
        if (typeof override[field] !== 'number' || !Number.isFinite(override[field]) || override[field] <= 0) fail(`Invalid size surface override ${field}`);
      }
      const horizontalInset = surface.safeInsetMm + (surface.kind === 'wrap' ? surface.handleGapMm / 2 : 0);
      if (horizontalInset * 2 >= override.widthMm || surface.safeInsetMm * 2 >= override.heightMm) fail('Size surface override has no printable area');
    }
  }
  if (type.status === 'ready') {
    if (type.sizeLabel.trim().toLowerCase() === 'color') fail('Ready type size option label must be different from Color');
    if (!colorIds.size || !sizeIds.size || !surfaceIds.size) fail('Ready type requires colors, sizes, and surfaces');
    if (!type.combinations.some(combination => combination.enabled)) fail('Ready type requires an enabled combination');
    const duplicateLabel = duplicateEnabledOptionLabel(type);
    if (duplicateLabel) fail(`Ready type requires unique ${duplicateLabel} names for enabled options after trimming`);
    for (const combination of type.combinations.filter(item => item.enabled)) {
      const size = type.sizes.find(item => item.id === combination.sizeId);
      if (Number((combination.price ?? size.price).toFixed(2)) <= 0) fail('Ready type requires a positive sale price for every enabled combination');
    }
  }
  if(type.kind==='calendar') {
    if(!Number.isInteger(type.calendarYear)||type.calendarYear<1900||type.calendarYear>9999)fail('Invalid calendar year');
    const covers=type.surfaces.filter(surface=>surface.pageRole==='cover');
    const months=type.surfaces.filter(surface=>surface.pageRole==='month');
    if(type.surfaces.length!==13||covers.length!==1||months.length!==12||new Set(months.map(surface=>surface.month)).size!==12||months.some(surface=>!Number.isInteger(surface.month)||surface.month<1||surface.month>12)||type.surfaces.some(surface=>surface.kind!=='flat'||surface.views.length!==1||surface.views[0]!=='front')||covers[0]?.month!=null)fail('Calendar requires one cover and twelve unique months');
  } else if(type.calendarYear!=null||type.surfaces.some(surface=>surface.pageRole!=null||surface.month!=null))fail('Calendar metadata requires a calendar type');
  return type;
}

export function createCatalogProduct(type, design, options) {
  return createCatalogProductSnapshot(type, design, options);
}

function createCatalogProductSnapshot(type, design, options, allowDraft = false) {
  validateProductType(type);
  if (type.status !== 'ready' && !(allowDraft && type.status === 'draft')) fail('Product type must be ready');
  if (!design || typeof design !== 'object') fail('Design is required');
  assertId(design.id, 'design id');
  assertText(design.title, 'design title');
  if (typeof design.imageUrl !== 'string') fail('Invalid design imageUrl');
  if (!options || typeof options !== 'object') fail('Product options are required');
  assertId(options.id, 'product id');
  if (options.batchId != null) assertId(options.batchId, 'batch id');
  const requestedColors = options.colorIds == null ? type.colors.map(color => color.id) : options.colorIds;
  const requestedSizes = options.sizeIds == null ? type.sizes.map(size => size.id) : options.sizeIds;
  if (!Array.isArray(requestedColors) || !requestedColors.length || requestedColors.some(id => !type.colors.some(color => color.id === id))) fail('Invalid selected color');
  if (!Array.isArray(requestedSizes) || !requestedSizes.length || requestedSizes.some(id => !type.sizes.some(size => size.id === id))) fail('Invalid selected size');
  if (new Set(requestedColors).size !== requestedColors.length || new Set(requestedSizes).size !== requestedSizes.length) fail('Selections must be unique');
  const selectedColors = new Set(requestedColors);
  const selectedSizes = new Set(requestedSizes);
  const variants = [];
  for (const combination of type.combinations) {
    if (!combination.enabled || !selectedColors.has(combination.colorId) || !selectedSizes.has(combination.sizeId)) continue;
    const color = type.colors.find(item => item.id === combination.colorId);
    const size = type.sizes.find(item => item.id === combination.sizeId);
    const hasCostOverride = Object.hasOwn(combination, 'cost');
    const hasPriceOverride = Object.hasOwn(combination, 'price');
    variants.push({
      id: variantId(options.id, color.id, size.id),
      colorId: color.id, sizeId: size.id,
      colorName: color.name, colorHex: color.hex, sizeName: size.name,
      sku: variantSku(options.id, type.id, color.code, size.id),
      enabled: true, cost: hasCostOverride ? combination.cost : size.cost,
      price: hasPriceOverride ? combination.price : size.price,
    });
  }
  if (!variants.length) fail('Selected color and size have no enabled combination');
  const typeSnapshot = clone(type);
  const selectedSizeIds = new Set(variants.map(variant => variant.sizeId));
  const layouts = type.surfaces.map(surface => {
    const isInitialSurface = surface.kind === 'wrap' || surface.views.includes('front') || type.surfaces.length === 1;
    // Initial artwork must fit every selected size, including narrower size-specific safe areas.
    const placement = type.sizes.filter(size => selectedSizeIds.has(size.id)).reduce((placement, size) => {
      const effectiveSurface = {...surface, ...size.surfaceOverrides?.[surface.id]};
      const rect = getPrintableRect(effectiveSurface);
      if (placement.rotation === 0 && placement.x >= rect.x && placement.y >= rect.y
        && placement.x + placement.width <= rect.x + rect.width && placement.y + placement.height <= rect.y + rect.height) return placement;
      return constrainSurfacePlacement(placement, effectiveSurface);
    }, clone(surface.kind === 'wrap' ? MUG_PLACEMENT : DEFAULT_PLACEMENT));
    return {
      surfaceId: surface.id, artworkUrl: isInitialSurface ? design.imageUrl : '', designId: design.id,
      placement,
      ...(surface.kind === 'wrap' ? { mode: 'single' } : {}),
      ...(type.kind==='calendar'?{layers:createCalendarLayers(surface,type.calendarYear,design.imageUrl,design.id).map(layer=>fitLayerToSurfaces(layer,type.sizes.filter(size=>selectedSizeIds.has(size.id)).map(size=>({...surface,...size.surfaceOverrides?.[surface.id]}))))}:{}),
    };
  });
  const first = variants[0];
  const now = new Date().toISOString();
  const product = {
    id: options.id, title: generatedProductTitle(design.title, type.title), kind: type.kind,
    color: first.colorHex, mockupBackgroundColor: type.defaultBackground, price: first.price,
    artworkUrl: design.imageUrl, designId: design.id, placement: clone(layouts[0]?.placement || DEFAULT_PLACEMENT),
    createdAt: now, status: 'draft', sizes: [...new Set(variants.map(variant => variant.sizeName))], revision: 1,
    catalog: {
      version: 1, typeId: type.id, typeRevision: type.revision, typeSnapshot,
      designVersion: Number.isInteger(design.version) && design.version > 0 ? design.version : 1,
      variants, layouts, selectedColorId: first.colorId, selectedSizeId: first.sizeId,
      ...(['calendar','backpack','slide-sandals'].includes(type.kind)?{selectedSurfaceId:type.surfaces[0].id}:{}),
      ...(options.batchId ? { batchId: options.batchId } : {}),
    },
  };
  if (WRAP_PRODUCT_KIND_SET.has(type.kind)) {
    product.backArtworkUrl = design.imageUrl;
    const backSurface = type.surfaces.find(surface => surface.views.includes('back'));
    const backLayout = layouts.find(layout => layout.surfaceId === backSurface?.id) || layouts[0];
    product.backPlacement = clone(backLayout?.placement || MUG_PLACEMENT);
  }
  return product;
}

// Read compatibility requires renderer primitive shapes, never current authoring or readiness policy.
// Historical snapshots keep their authored values; malformed unknown legacy fields need explicit repair.
export function hasCatalogSnapshot(product) {
  const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const rows = (value, fields) => Array.isArray(value) && value.length > 0
    && value.every(item => record(item) && fields.every(field => typeof item[field] === 'string'));
  const placement = value => record(value) && ['x', 'y', 'width', 'height', 'rotation'].every(field => typeof value[field] === 'number');
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const positive = value => finite(value) && value > 0;
  const layer = value => record(value) && typeof value.id === 'string' && Boolean(value.id)
    && ['x', 'y', 'rotation'].every(field => finite(value[field])) && positive(value.width) && positive(value.height)
    && (value.type === 'image' ? typeof value.src === 'string'
      : value.type === 'text' && typeof value.text === 'string' && positive(value.sizePt) && finite(value.weight)
        && ['font', 'color'].every(field => typeof value[field] === 'string' && Boolean(value[field].trim()))
        && (value.align == null || typeof value.align === 'string')
        && (value.tracking == null || finite(value.tracking)));
  const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const physicalShape = surface => ['widthMm', 'heightMm', 'dpi'].every(field => positive(surface[field]))
    && ['safeInsetMm', 'handleGapMm'].every(field => nonnegative(surface[field]));
  const sizeOverrides = size => size.surfaceOverrides == null || (record(size.surfaceOverrides)
    && Object.values(size.surfaceOverrides).every(override => record(override)
      && ['widthMm', 'heightMm', 'dpi'].every(field => override[field] === undefined || positive(override[field]))
      && ['safeInsetMm', 'handleGapMm'].every(field => override[field] === undefined || nonnegative(override[field]))));
  const catalog = product?.catalog;
  if (!record(catalog) || catalog.version !== 1 || !record(catalog.typeSnapshot)) return false;
  const type = catalog.typeSnapshot;
  return typeof catalog.typeId === 'string' && typeof catalog.typeRevision === 'number'
    && typeof type.id === 'string' && typeof type.title === 'string' && typeof type.sizeLabel === 'string'
    && PRODUCT_KIND_SET.has(type.kind) && PRODUCT_KIND_SET.has(type.templateKind)
    && STATUS_VALUES.has(type.status) && Number.isInteger(type.revision) && type.revision > 0
    && typeof type.templateRevision === 'string' && Boolean(type.templateRevision)
    && typeof type.currency === 'string' && /^[A-Z]{3}$/.test(type.currency)
    && rows(type.colors, ['id', 'name', 'hex']) && rows(type.sizes, ['id', 'name'])
    && rows(type.combinations, ['colorId', 'sizeId']) && rows(type.surfaces, ['id', 'kind'])
    && type.sizes.every(sizeOverrides)
    && type.surfaces.every(surface => typeof surface.name === 'string' && ['flat', 'wrap'].includes(surface.kind)
      && physicalShape(surface) && Array.isArray(surface.views) && surface.views.length > 0
      && surface.views.every(view => ['front', 'back'].includes(view)))
    && rows(catalog.variants, ['id', 'colorId', 'sizeId'])
    && catalog.variants.every(variant => typeof variant.enabled === 'boolean' && typeof variant.price === 'number')
    && Array.isArray(catalog.layouts) && catalog.layouts.every(layout => record(layout)
      && typeof layout.surfaceId === 'string' && typeof layout.artworkUrl === 'string' && placement(layout.placement)
      && (layout.layers == null || (Array.isArray(layout.layers) && layout.layers.every(layer))))
    && typeof catalog.selectedColorId === 'string' && typeof catalog.selectedSizeId === 'string';
}

export function productHasInk(product) {
  if (!product?.catalog) return Boolean(product?.artworkUrl || (
    typeof product?.kind === 'string' && Object.hasOwn(TYPE_DEFAULTS, product.kind)
    && TYPE_DEFAULTS[product.kind].views.includes('back')
    && typeof product.backArtworkUrl === 'string' && product.backArtworkUrl));
  if (!hasCatalogSnapshot(product)) return false;
  const { layouts, selectedColorId, typeSnapshot } = product.catalog;
  const authoredInk = layouts.some(layout => {
    const surface = typeSnapshot.surfaces.find(item => item.id === layout.surfaceId);
    return surface && layoutDrawsInk(layout, surface, selectedColorId);
  });
  if (authoredInk) return true;
  if ((typeSnapshot.kind === 'calendar' || typeSnapshot.templateKind === 'calendar') && product.catalog.selectedSurfaceId != null
    && !typeSnapshot.surfaces.some(surface => surface.id === product.catalog.selectedSurfaceId && surface.views.includes('front'))) return false;
  return ['front', 'back'].some(view => {
    const selectedId = typeSnapshot.surfaces.find(surface => surface.id === product.catalog.selectedSurfaceId && surface.views.includes(view))?.id;
    const surface = resolvePrintSurface(product.catalog, view, selectedId);
    if (!surface || layouts.some(layout => layout.surfaceId === surface.id)) return false;
    // Only an absent authoritative layout uses the renderer's per-view flat fallback.
    return Boolean(view === 'back' ? product.backArtworkUrl : product.artworkUrl);
  });
}

export function validateCatalogProduct(product) {
  if (!product || typeof product !== 'object' || Array.isArray(product)) fail('Catalog product is required');
  assertId(product.id, 'product id');
  if (!Number.isInteger(product.revision) || product.revision < 1) fail('Invalid product revision');
  if (product.mockupBackgroundColor !== undefined && (typeof product.mockupBackgroundColor !== 'string' || !HEX_COLOR.test(product.mockupBackgroundColor))) fail('Invalid mockup background: use a 6-digit hex color');
  if (product.artworkUrl != null) assertLayerSource(product.artworkUrl, 'product artwork source');
  if (product.backArtworkUrl != null) assertLayerSource(product.backArtworkUrl, 'product back artwork source');
  const catalog = product.catalog;
  if (!catalog || catalog.version !== 1) fail('Invalid product catalog');
  validateProductType(catalog.typeSnapshot);
  // The enclosing product must satisfy Ready semantics without rewriting its captured type status.
  if (['ready', 'synced'].includes(product.status)) validateProductType({...catalog.typeSnapshot, status: 'ready'});
  if (product.kind !== catalog.typeSnapshot.kind) fail('Product kind must match its type snapshot');
  if (catalog.typeId !== catalog.typeSnapshot.id || catalog.typeRevision !== catalog.typeSnapshot.revision) fail('Invalid type snapshot reference');
  if (!Number.isInteger(catalog.designVersion) || catalog.designVersion < 1) fail('Invalid design version');
  if (catalog.batchId != null) assertId(catalog.batchId, 'batch id');
  const colors = new Map(catalog.typeSnapshot.colors.map(color => [color.id, color]));
  const sizes = new Map(catalog.typeSnapshot.sizes.map(size => [size.id, size]));
  const enabled = new Set(catalog.typeSnapshot.combinations.filter(item => item.enabled).map(item => `${item.colorId}:${item.sizeId}`));
  if (!Array.isArray(catalog.variants) || !catalog.variants.length) fail('Catalog product requires variants');
  const variantIds = new Set();
  const variantPairs = new Set();
  let enabledVariantCount = 0;
  for (const variant of catalog.variants) {
    assertId(variant?.id, 'variant id');
    if (variantIds.has(variant.id)) fail('Variant ids must be unique');
    variantIds.add(variant.id);
    const pair = `${variant.colorId}:${variant.sizeId}`;
    if (variantPairs.has(pair)) fail('Variant color and size pairs must be unique');
    variantPairs.add(pair);
    if (!colors.has(variant.colorId) || !sizes.has(variant.sizeId) || !enabled.has(`${variant.colorId}:${variant.sizeId}`)) fail('Variant references an invalid combination');
    if (variant.colorName !== colors.get(variant.colorId).name || variant.colorHex !== colors.get(variant.colorId).hex || variant.sizeName !== sizes.get(variant.sizeId).name) fail('Variant snapshot does not match its type snapshot');
    assertText(variant.sku, 'variant sku');
    if (typeof variant.enabled !== 'boolean') fail('Invalid variant enabled value');
    if (variant.enabled && ['ready', 'synced'].includes(product.status)) assertText(variant.sku, 'variant sku', 255);
    if (variant.enabled) enabledVariantCount += 1;
    assertMoney(variant.cost, 'variant cost', { nullable: true });
    assertMoney(variant.price, 'variant price');
    if (variant.enabled && ['ready', 'synced'].includes(product.status) && Number(variant.price.toFixed(2)) <= 0) fail('Ready catalog product requires a positive sale price for every enabled variant');
  }
  const selectedPair = `${catalog.selectedColorId}:${catalog.selectedSizeId}`;
  const selectedVariant = catalog.variants.find(variant => `${variant.colorId}:${variant.sizeId}` === selectedPair);
  if (!colors.has(catalog.selectedColorId) || !sizes.has(catalog.selectedSizeId) || !selectedVariant || (enabledVariantCount && !selectedVariant.enabled)) fail('Invalid selected variant');
  if (product.status !== 'draft' && enabledVariantCount === 0) fail('Ready catalog product requires an enabled variant');
  if (['ready', 'synced'].includes(product.status) && enabledVariantCount > 2048) fail('Ready catalog product exceeds Shopify\'s 2048 enabled variant limit');
  const surfaces = new Map(catalog.typeSnapshot.surfaces.map(surface => [surface.id, surface]));
  const layoutSurfaces = new Set();
  if (!Array.isArray(catalog.layouts) || catalog.layouts.some(layout => {
    const surface = surfaces.get(layout?.surfaceId);
    if (!surface || layoutSurfaces.has(layout.surfaceId) || typeof layout.artworkUrl !== 'string') return true;
    layoutSurfaces.add(layout.surfaceId);
    assertLayerSource(layout.artworkUrl, 'layout artwork source');
    if (layout.layers != null) {
      assertLayers(layout.layers, 'layout layer');
      const layerSizes = [...new Set(catalog.variants.filter(variant => variant.enabled).map(variant => variant.sizeId))];
      if (!layerSizes.length) layerSizes.push(catalog.selectedSizeId);
      for (const sizeId of layerSizes) {
        const resolvedSurface = {...surface, ...sizes.get(sizeId)?.surfaceOverrides?.[surface.id]};
        for (const layer of layout.layers) assertPlacementOnSurface(layer, resolvedSurface, 'layout layer placement');
      }
    }
    try {
      const variantSizes = [...new Set(catalog.variants.map(variant => variant.sizeId))];
      for (const sizeId of variantSizes) {
        const override = sizes.get(sizeId)?.surfaceOverrides?.[surface.id];
        const resolvedSurface = override ? { ...surface, ...override } : surface;
        assertPlacementOnSurface(layout.placement, resolvedSurface, 'layout placement');
        if (layout.secondaryPlacement != null) assertPlacementOnSurface(layout.secondaryPlacement, resolvedSurface, 'secondary layout placement');
      }
    } catch { return true; }
    if (layout.secondaryArtworkUrl != null) assertLayerSource(layout.secondaryArtworkUrl, 'secondary layout artwork source');
    if (layout.colorArtworks != null && (!layout.colorArtworks || typeof layout.colorArtworks !== 'object' || Array.isArray(layout.colorArtworks) ||
      Object.entries(layout.colorArtworks).some(([colorId, artworkUrl]) => !colors.has(colorId) || typeof artworkUrl !== 'string'))) return true;
    for (const artworkUrl of Object.values(layout.colorArtworks || {})) assertLayerSource(artworkUrl, 'color artwork source');
    return layout.mode != null && !['single', 'opposed', 'continuous'].includes(layout.mode);
  })) fail('Invalid catalog layouts');
  if(catalog.selectedSurfaceId!=null&&!surfaces.has(catalog.selectedSurfaceId))fail('Invalid selected print surface');
  if(catalog.typeSnapshot.kind==='calendar'&&layoutSurfaces.size!==13)fail('Calendar requires a layout for every page');
  validateStoreOverrides(product);
  assertCatalogTextRasterBudget(product);
  return product;
}

export function validateStoreOverrides(product, storeIds) {
  const overrides = product?.storeOverrides;
  if (overrides == null) return product;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) fail('Invalid store overrides');
  const knownStores = storeIds == null ? null : new Set(storeIds);
  const variants = new Map((product.catalog?.variants || []).map(variant => [variant.id, variant]));
  const enabledVariantIds = [...variants.values()].filter(variant => variant.enabled).map(variant => variant.id);
  const baseCurrency = product.catalog?.typeSnapshot.currency;
  for (const [storeId, override] of Object.entries(overrides)) {
    assertId(storeId, 'store override id');
    if (knownStores && !knownStores.has(storeId)) fail('Store override references an unknown store');
    if (!override || typeof override !== 'object' || Array.isArray(override)) fail('Invalid store override');
    if (override.title != null && (typeof override.title !== 'string' || !override.title.trim() || override.title.length > 240)) fail('Invalid store override title');
    if (override.description != null && (typeof override.description !== 'string' || override.description.length > 50000)) fail('Invalid store override description');
    if (override.descriptionHtml != null && (typeof override.descriptionHtml !== 'string' || override.descriptionHtml.length > 50000)) fail('Invalid store override descriptionHtml');
    if (typeof override.currency !== 'string' || !/^[A-Z]{3}$/.test(override.currency)) fail('Invalid store override currency');
    if (!override.prices || typeof override.prices !== 'object' || Array.isArray(override.prices)) fail('Invalid store override prices');
    for (const [variantId, price] of Object.entries(override.prices)) {
      if (!variants.has(variantId)) fail('Store override price references an unknown variant');
      assertMoney(price, 'store override price');
    }
    if (baseCurrency && override.currency !== baseCurrency) {
      const missingPrice = enabledVariantIds.find(variantId => !Object.hasOwn(override.prices, variantId));
      if (missingPrice) fail('Foreign currency override requires a price for every enabled variant');
    }
    if (['ready', 'synced'].includes(product.status)) {
      for (const variantId of enabledVariantIds) {
        const price = Object.hasOwn(override.prices, variantId) ? override.prices[variantId] : variants.get(variantId).price;
        if (!Number.isFinite(price) || Number(price.toFixed(2)) <= 0) fail('Ready store override requires a positive effective sale price for every enabled variant');
      }
    }
  }
  return product;
}

export function duplicateCatalogProduct(product, options = {}) {
  validateCatalogProduct(product);
  const id = options.id || `${product.kind}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
  assertId(id, 'product id');
  const createdAt = options.now || new Date().toISOString();
  assertText(createdAt, 'createdAt');
  const cloned = clone(product);
  const {
    mockupIds,
    remoteId,
    remoteProductId,
    remoteVariantIds,
    remoteMaps,
    lastSync,
    syncedAt,
    syncStatus,
    ...local
  } = cloned;
  void mockupIds;
  void remoteId;
  void remoteProductId;
  void remoteVariantIds;
  void remoteMaps;
  void lastSync;
  void syncedAt;
  void syncStatus;
  const variantIdMap = new Map();
  const variants = local.catalog.variants.map(variant => {
    const nextId = variantId(id, variant.colorId, variant.sizeId);
    variantIdMap.set(variant.id, nextId);
    const color = local.catalog.typeSnapshot.colors.find(item => item.id === variant.colorId);
    return {
      ...variant,
      id: nextId,
      sku: variantSku(id, local.catalog.typeId, color?.code || variant.colorId, variant.sizeId),
    };
  });
  const storeOverrides = local.storeOverrides && Object.fromEntries(Object.entries(local.storeOverrides).map(([storeId, override]) => [
    storeId,
    {
      ...override,
      prices: Object.fromEntries(Object.entries(override.prices).map(([oldVariantId, price]) => [variantIdMap.get(oldVariantId), price])),
    },
  ]));
  const duplicate = {
    ...local,
    id,
    title: duplicateProductTitle(local.title),
    revision: 1,
    status: 'draft',
    createdAt,
    slots: local.slots?.map((slot, index) => ({ ...slot, id: variantId(id, 'slot', String(index + 1)) })),
    ...(storeOverrides ? { storeOverrides } : {}),
    catalog: {
      ...local.catalog,
      variants,
    },
  };
  delete duplicate.catalog.batchId;
  validateCatalogProduct(duplicate);
  return duplicate;
}

// The switcher strip of the editor lists the batch the user configured in one pass. A duplicate of a catalog
// product drops the batch id on purpose, so it stands alone even though it keeps the design of its original.
// Only a legacy product, one saved before the catalog existed, still groups on the design alone.
export function productsInBatchOf(products, product) {
  const list = Array.isArray(products) ? products : [];
  if (!product) return [];
  if (product.catalog?.batchId) return list.filter(item => item.catalog?.batchId === product.catalog.batchId);
  if (product.catalog || !product.designId) return [];
  return list.filter(item => !item.catalog && item.designId === product.designId);
}

export function createSeedProductTypes() {
  return Object.keys(TYPE_DEFAULTS).map(kind => createProductType(kind, `generic-${kind}`));
}

function stableSuffix(value) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function legacyTypeId(productId) {
  const candidate = `legacy-${productId}`;
  return candidate.length <= 128 ? candidate : `legacy-${productId.slice(0, 108)}-${stableSuffix(productId)}`;
}

function implicitLegacyDesignId(productId, designs) {
  const base = `legacy-design-${stableSuffix(productId)}`;
  const alternate = `${base}-${skuDigest(productId).toLowerCase()}`;
  // Bound retries even when a merchant already owns every deterministic candidate.
  for (let attempt = 0; attempt <= 64; attempt++) {
    const id = attempt === 0 ? base : attempt === 1 ? alternate : `${alternate}-${attempt - 1}`;
    const existing = designs.get(id);
    if (!existing || (existing.source === 'catalog-migration' && existing.legacyProductId === productId)) return id;
  }
  fail(`Legacy migration for ${productId} could not allocate a design ID without overwriting an existing design; repair its saved designs explicitly before retrying migration`);
}

function createLegacyType(product) {
  const type = createProductType(product.kind, legacyTypeId(product.id), `${shortenGeneratedLabel(product.title, PRODUCT_TITLE_LIMIT - ' (legacy)'.length)} (legacy)`);
  // Migration preserves the asset identity of the saved legacy product.
  if (product.templateAssetRevision === undefined) delete type.templateAssetRevision;
  else type.templateAssetRevision = product.templateAssetRevision;
  const sizeNames = Array.isArray(product.sizes) && product.sizes.length ? product.sizes : ['Default'];
  const colorHex = typeof product.color === 'string' && HEX_COLOR.test(product.color) ? product.color : '#ffffff';
  type.legacyProductId = product.id;
  type.colors = [{ id: 'legacy-color', name: 'Màu đã lưu', hex: colorHex, code: 'LEGACY' }];
  type.sizes = sizeNames.map((name, index) => ({ id: `legacy-size-${index + 1}`, name, cost: null, price: product.price }));
  type.combinations = type.sizes.map(size => ({ colorId: 'legacy-color', sizeId: size.id, enabled: true }));
  const widthMm = (product.exportWidth || 1800) * 25.4 / 300;
  const heightMm = (product.exportHeight || 2400) * 25.4 / 300;
  const views = product.kind === 'poster' || NONPRINTABLE_BACK_KINDS.has(type.kind) || NONPRINTABLE_BACK_KINDS.has(type.templateKind) ? ['front'] : ['front', 'back'];
  // Calendars retain the factory's semantic pages; front/back cannot represent their month identity.
  // Legacy export geometry applies to every page without changing saved artwork or placement.
  type.surfaces = product.kind === 'calendar'
    ? type.surfaces.map(surface => ({...surface, widthMm, heightMm, dpi: 300, safeInsetMm: 0, handleGapMm: 0}))
    : views.map(view => ({
      id: view,
      name: view === 'front' ? 'Mặt trước legacy' : 'Mặt sau legacy',
      kind: 'flat',
      widthMm,
      heightMm,
      dpi: 300,
      safeInsetMm: 0,
      handleGapMm: 0,
      views: [view],
    }));
  if (product.kind === 'calendar' && Number.isInteger(product.calendarYear) && product.calendarYear >= 1900 && product.calendarYear <= 9999) {
    type.calendarYear = product.calendarYear;
  }
  type.createdAt = product.createdAt || type.createdAt;
  type.updatedAt = type.createdAt;
  if (legacyTypeNeedsDraft(type)) type.status = 'draft';
  validateProductType(type);
  return type;
}

function invalidLegacySizes(sizes) {
  // Preserve historical absent/falsy defaults, but never invent labels for provided malformed sizes.
  return Boolean(sizes) && (!Array.isArray(sizes) || sizes.some(name => typeof name !== 'string' || !name.trim()));
}

function provenSyntheticLegacyBack(type, product, backup, validationSource = product) {
  const original = backup?.products?.find(item => item.id === product.id && !item.catalog);
  if (!original || JSON.stringify(original) !== JSON.stringify(product) || type.id !== legacyTypeId(product.id)
    || type.legacyProductId !== product.id || type.kind !== product.kind || type.templateKind !== product.kind
    || type.templateRevision !== 'native-alpha-v4') return false;
  if (invalidLegacySizes(product.sizes)) return false;
  const front = createLegacyType(validationSource).surfaces[0];
  const back = {...front, id: 'back', name: 'Mặt sau legacy', views: ['back']};
  return type.surfaces.length === 2 && type.surfaces.some(surface => JSON.stringify(surface) === JSON.stringify(front))
    && type.surfaces.some(surface => JSON.stringify(surface) === JSON.stringify(back));
}

export async function migrateCatalog(store) {
  const products = await store.list('products');
  const designs = await store.list('designs');
  const legacyProducts = products.filter(product => !hasCatalogSnapshot(product));
  let existingBackup = await store.get('catalogBackups', 'catalog-v1');
  if (!existingBackup && legacyProducts.length) {
    const [productTypes, mockups, remoteMaps, customizations] = await Promise.all([
      store.list('productTypes'), store.list('mockups'), store.list('remoteMaps'), store.list('customizations'),
    ]);
    await store.upsert('catalogBackups', {
      id: 'catalog-v1', createdAt: new Date().toISOString(), products, productTypes, designs, mockups, remoteMaps, customizations,
    });
  }
  if (existingBackup && legacyProducts.length) {
    const backedUpIds = new Set((existingBackup.products || []).map(product => product.id));
    const additions = legacyProducts.filter(product => !backedUpIds.has(product.id));
    if (additions.length) {
      const productIds = new Set(additions.map(product => product.id));
      const designIds = new Set(additions.map(product => product.designId).filter(Boolean));
      const [productTypes, mockups, remoteMaps, customizations] = await Promise.all([
        store.list('productTypes'), store.list('mockups'), store.list('remoteMaps'), store.list('customizations'),
      ]);
      const appendMissing = (original, rows) => {
        const saved = original || [];
        const ids = new Set(saved.map(row => row.id));
        return [...saved, ...rows.filter(row => !ids.has(row.id)).map(clone)];
      };
      // Evidence is append-only by record ID. Never replace an earlier product or approved image recipe.
      existingBackup = {...existingBackup,
        products: appendMissing(existingBackup.products, additions),
        productTypes: appendMissing(existingBackup.productTypes, productTypes.filter(type => productIds.has(type.legacyProductId))),
        designs: appendMissing(existingBackup.designs, designs.filter(design => designIds.has(design.id))),
        mockups: appendMissing(existingBackup.mockups, mockups.filter(mockup => productIds.has(mockup.productId))),
        remoteMaps: appendMissing(existingBackup.remoteMaps, remoteMaps.filter(mapping => productIds.has(mapping.productId))),
        customizations: appendMissing(existingBackup.customizations, customizations.filter(record => productIds.has(record.productId))),
      };
      await store.upsert('catalogBackups', existingBackup);
    }
  }
  const existingTypes = new Map((await store.list('productTypes')).map(type => [type.id, type]));
  for (const seed of createSeedProductTypes()) {
    if (!existingTypes.has(seed.id)) {
      await store.upsert('productTypes', seed);
      existingTypes.set(seed.id, seed);
    }
  }
  const existingDesigns = new Map(designs.map(design => [design.id, design]));
  for (const product of legacyProducts) {
    const typeId = legacyTypeId(product.id);
    let type = existingTypes.get(typeId);
    const invalidSourceSizes = invalidLegacySizes(product.sizes);
    const invalidSourceTimestamp = Boolean(product.createdAt) && (typeof product.createdAt !== 'string' || !product.createdAt.trim());
    const invalidSourceDesignId = Boolean(product.designId) && (typeof product.designId !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(product.designId));
    const invalidSourceRevision = Boolean(product.revision) && (!Number.isSafeInteger(product.revision) || product.revision < 1);
    const invalidSourceCatalog = Boolean(product.catalog) && !hasCatalogSnapshot(product);
    const validationSource = invalidSourceSizes || invalidSourceTimestamp ? {...product,
      ...(invalidSourceSizes ? {sizes: ['Default']} : {}),
      ...(invalidSourceTimestamp ? {createdAt: undefined} : {}),
    } : product;
    if (type && type.legacyProductId !== product.id) {
      // A merchant-authored type owns this ID. Validate the source contract, then preserve both records.
      createLegacyType(validationSource);
      continue;
    }
    let repaired = false;
    if (type?.legacyProductId === product.id && (NONPRINTABLE_BACK_KINDS.has(type.kind) || NONPRINTABLE_BACK_KINDS.has(type.templateKind))
      && type.surfaces.some(surface => surface.views.includes('back'))) {
      const backup = existingBackup || await store.get('catalogBackups', 'catalog-v1');
      if (!provenSyntheticLegacyBack(type, product, backup, validationSource)) fail(`Legacy migration for ${product.id} has an unverified nonprintable back surface; repair its saved type explicitly before retrying migration`);
      const repairBackupId = `catalog-legacy-back-${stableSuffix(product.id)}`;
      if (!await store.get('catalogBackups', repairBackupId)) {
        await store.upsert('catalogBackups', {id: repairBackupId, createdAt: new Date().toISOString(), productId: product.id,
          sourceBackupId: 'catalog-v1', product: clone(product), productType: clone(type)});
      }
      type = {...type, surfaces: type.surfaces.filter(surface => !surface.views.includes('back')), sizes: type.sizes.map(size => {
        if (!size.surfaceOverrides || !Object.hasOwn(size.surfaceOverrides, 'back')) return size;
        const {back, ...surfaceOverrides} = size.surfaceOverrides;
        return {...size, surfaceOverrides};
      })};
      repaired = true;
    }
    // Preserve older API-authored partial records until the merchant explicitly repairs these fields.
    // Do not fabricate a catalog snapshot or bypass the earlier nonprintable-back provenance guard.
    if (type?.legacyProductId === product.id && invalidTypeRenderingContract(type)) {
      // Only these newly restricted fields defer migration; older fatal geometry and identity checks still run.
      if (invalidSourceCatalog || invalidSourceSizes) createLegacyType(validationSource);
      const legacyValidationType = type.status === 'ready' && legacyTypeNeedsDraft(type) ? {...type, status: 'draft'} : type;
      validateProductTypeRecord(legacyValidationType, true);
      continue;
    }
    if (type?.legacyProductId === product.id && type.status === 'ready' && legacyTypeNeedsDraft(type)) {
      // A previous startup may have saved the legacy type before product creation failed.
      type = {...type, status: 'draft'};
      repaired = true;
    }
    if (invalidSourceSizes || invalidSourceTimestamp || invalidSourceDesignId || invalidSourceRevision || invalidSourceCatalog) {
      // Invalid historical labels, timestamps, explicit design IDs or revisions need explicit repair.
      // Verify the old geometry contract before deferring, without persisting replacement source values.
      createLegacyType(validationSource);
      if (type) validateProductType(type);
      if (repaired) {
        await store.upsert('productTypes', type);
        existingTypes.set(type.id, type);
      }
      continue;
    }
    if (repaired) {
      validateProductType(type);
      await store.upsert('productTypes', type);
      existingTypes.set(type.id, type);
    }
    if (!type) {
      type = createLegacyType(product);
      await store.upsert('productTypes', type);
      existingTypes.set(type.id, type);
    }
    const designId = product.designId || implicitLegacyDesignId(product.id, existingDesigns);
    let design = existingDesigns.get(designId);
    if (!design) {
      design = {
        id: designId,
        title: product.title,
        imageUrl: product.artworkUrl || '',
        createdAt: product.createdAt || new Date().toISOString(),
        tags: [],
        source: 'catalog-migration',
        legacyProductId: product.id,
        version: 1,
      };
      await store.upsert('designs', design);
      existingDesigns.set(design.id, design);
    }
    const migrated = createCatalogProductSnapshot(type, design, {
      id: product.id, colorIds: type.colors.map(color => color.id), sizeIds: type.sizes.map(size => size.id),
    }, true);
    migrated.catalog.layouts = migrated.catalog.layouts.map(layout => {
      const isBack = layout.surfaceId === 'back';
      const placement = clone(isBack ? (product.backPlacement || product.placement) : product.placement);
      // Generated calendar photos render their own rectangle, so migrate the saved image geometry into that layer.
      const photoPlacement = product.kind === 'calendar'
        ? Object.fromEntries(['x', 'y', 'width', 'height', 'rotation'].map(field => [field, placement[field]])) : undefined;
      return {
        ...layout,
        artworkUrl: isBack ? (product.backArtworkUrl || '') : (product.artworkUrl || ''),
        placement,
        ...(photoPlacement ? {layers: layout.layers.map(layer => layer.type === 'image' && layer.id === 'calendar-photo'
          ? {...layer, ...photoPlacement} : layer)} : {}),
      };
    });
    const status = type.status === 'draft' || Number(product.price.toFixed(2)) <= 0 ? 'draft' : (product.status ?? migrated.status);
    await store.upsert('products', { ...migrated, ...product, status, revision: product.revision || 1, catalog: migrated.catalog });
  }
}
