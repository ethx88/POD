import {PHOTO_PRODUCT_KINDS, NEW_PRODUCT_PROFILES} from '../../shared/product-kinds.mjs';
import {NEW_PRINT_CALIBRATION} from '../../shared/product-print-calibration.mjs';
const PHOTO_KINDS = new Set(PHOTO_PRODUCT_KINDS);

const VIEW_CROPS = Object.freeze({
  front: Object.freeze({ x: 0, y: 0, width: 0.5, height: 1 }),
  back: Object.freeze({ x: 0.5, y: 0, width: 0.5, height: 1 }),
});

function surface(kind, view, quad, options = {}) {
  return Object.freeze({
    kind,
    view,
    templateUrl: `/mockup-templates/v4/${kind}.png`,
    materialLayerUrl: `/mockup-templates/v4/layers/${kind}-optical.png`,
    coverageLayerUrl: `/mockup-templates/v4/layers/${kind}-source.png`,
    shadowLayerUrl: `/mockup-templates/v4/layers/${kind}-shadow.png`,
    templateView: VIEW_CROPS[view],
    quad: Object.freeze(quad.map((point) => Object.freeze(point))),
    material: options.material ?? 'cloth',
    displacement: options.displacement ?? 0.72,
    cylindricalArc: options.cylindricalArc ?? 0,
    cylindricalSag: options.cylindricalSag ?? 0,
    verticalArc: options.verticalArc ?? 0,
    preserveSourceColor: options.preserveSourceColor ?? false,
    occlusions: Object.freeze((options.occlusions ?? []).map((path) => Object.freeze(path.map((point) => Object.freeze(point))))),
  });
}

// Coordinates are normalized within a single square of the front/back diptych.
// They are intentionally centralized so photo-specific calibration stays data-only.
export const PRODUCT_SURFACES = Object.freeze({
  ...Object.fromEntries(Object.entries(NEW_PRINT_CALIBRATION).map(([kind,views])=>[kind,Object.freeze(Object.fromEntries(Object.entries(views).map(([view,config])=>[view,surface(kind,view,config.quad,{...config,material:view==='back'&&['mousepad','doormat','pet-food-mat','bath-mat','garden-kneeling-pad','yoga-mat'].includes(kind)?'rubber':NEW_PRODUCT_PROFILES[kind].profile,preserveSourceColor:view==='back'&&['mousepad','doormat','canvas','pet-food-mat','bath-mat','garden-kneeling-pad','yoga-mat','picnic-blanket','wall-clock'].includes(kind)})])))])),
  tshirt: Object.freeze({
    front: surface('tshirt', 'front', [{ x: .32, y: .29 }, { x: .68, y: .29 }, { x: .68, y: .72 }, { x: .32, y: .72 }]),
    back: surface('tshirt', 'back', [{ x: .32, y: .27 }, { x: .68, y: .27 }, { x: .68, y: .72 }, { x: .32, y: .72 }]),
  }),
  sweatshirt: Object.freeze({
    front: surface('sweatshirt', 'front', [{ x: .32, y: .26 }, { x: .68, y: .26 }, { x: .68, y: .72 }, { x: .32, y: .72 }], { displacement: .82 }),
    back: surface('sweatshirt', 'back', [{ x: .32, y: .24 }, { x: .68, y: .24 }, { x: .68, y: .72 }, { x: .32, y: .72 }], { displacement: .82 }),
  }),
  hoodie: Object.freeze({
    front: surface('hoodie', 'front', [{ x: .31, y: .365 }, { x: .69, y: .365 }, { x: .69, y: .60 }, { x: .31, y: .60 }], { displacement: .9 }),
    back: surface('hoodie', 'back', [{ x: .31, y: .40 }, { x: .69, y: .40 }, { x: .69, y: .78 }, { x: .31, y: .78 }], { displacement: .9 }),
  }),
  mug: Object.freeze({
    front: surface('mug', 'front', [{ x: .18, y: .28 }, { x: .58, y: .28 }, { x: .58, y: .73 }, { x: .18, y: .73 }], { material: 'ceramic', displacement: .25, cylindricalArc: 1.52, cylindricalSag: .027 }),
    back: surface('mug', 'back', [{ x: .43, y: .28 }, { x: .83, y: .28 }, { x: .83, y: .73 }, { x: .43, y: .73 }], { material: 'ceramic', displacement: .25, cylindricalArc: 1.52, cylindricalSag: .027 }),
  }),
  tote: Object.freeze({
    front: surface('tote', 'front', [{ x: .30, y: .48 }, { x: .70, y: .48 }, { x: .70, y: .79 }, { x: .30, y: .79 }], { displacement: .78 }),
    back: surface('tote', 'back', [{ x: .30, y: .48 }, { x: .70, y: .48 }, { x: .70, y: .79 }, { x: .30, y: .79 }], { displacement: .78 }),
  }),
});

export function normalizeView(view) {
  return view === 'back' ? 'back' : 'front';
}

export function getSurfaceConfig(kind, view = 'front', templateAssetRevision) {
  const safeKind = PHOTO_KINDS.has(kind) ? kind : 'tshirt';
  const config = PRODUCT_SURFACES[safeKind][normalizeView(view)];
  if (templateAssetRevision === undefined) return config;
  if (safeKind !== 'pet-bowl' || templateAssetRevision !== 'pet-bowl-r2') throw new Error('Unsupported template asset revision');
  const root = '/mockup-templates/v4/revisions/pet-bowl-r2';
  return Object.freeze({...config,
    templateUrl: `${root}/pet-bowl.png`,
    materialLayerUrl: `${root}/layers/pet-bowl-optical.png`,
    coverageLayerUrl: `${root}/layers/pet-bowl-source.png`,
    shadowLayerUrl: `${root}/layers/pet-bowl-shadow.png`,
  });
}

export function mapArtworkPoint(quad, u, v) {
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  const oneMinusU = 1 - u;
  const oneMinusV = 1 - v;
  return {
    x: topLeft.x * oneMinusU * oneMinusV + topRight.x * u * oneMinusV + bottomRight.x * u * v + bottomLeft.x * oneMinusU * v,
    y: topLeft.y * oneMinusU * oneMinusV + topRight.y * u * oneMinusV + bottomRight.y * u * v + bottomLeft.y * oneMinusU * v,
  };
}

export function inverseBilinear(quad, x, y) {
  const [a, b, c, d] = quad;
  let u = 0.5;
  let v = 0.5;
  for (let iteration = 0; iteration < 10; iteration += 1) {
    const point = mapArtworkPoint(quad, u, v);
    const errorX = point.x - x;
    const errorY = point.y - y;
    if (Math.abs(errorX) + Math.abs(errorY) < 1e-8) break;
    const duX = (b.x - a.x) * (1 - v) + (c.x - d.x) * v;
    const duY = (b.y - a.y) * (1 - v) + (c.y - d.y) * v;
    const dvX = (d.x - a.x) * (1 - u) + (c.x - b.x) * u;
    const dvY = (d.y - a.y) * (1 - u) + (c.y - b.y) * u;
    const determinant = duX * dvY - duY * dvX;
    if (Math.abs(determinant) < 1e-10) return null;
    u -= (errorX * dvY - errorY * dvX) / determinant;
    v -= (duX * errorY - duY * errorX) / determinant;
  }
  if (u < -1e-5 || u > 1 + 1e-5 || v < -1e-5 || v > 1 + 1e-5) return null;
  return { u: clamp(u, 0, 1), v: clamp(v, 0, 1) };
}

// Inverse orthographic projection of a cylinder viewed slightly from above.
// Horizontal rings bow down toward the camera; the full print region, not each
// artwork's fitted rectangle, defines the cylinder so off-center ink stays attached.
export function inverseSurfaceProjection(u, v, arc = 0, sag = 0, verticalArc = 0) {
  if (!arc) return { u, v };
  const halfArc = arc / 2;
  const theta = Math.asin(clamp((u * 2 - 1) * Math.sin(halfArc), -1, 1));
  const bow = sag * (Math.cos(theta) - Math.cos(halfArc)) / (1 - Math.cos(halfArc));
  const flatV = (v - bow - Math.max(0, -sag)) / (1 - Math.abs(sag));
  const projectedV = verticalArc && flatV >= 0 && flatV <= 1
    ? Math.asin((flatV * 2 - 1) * Math.sin(verticalArc / 2)) / verticalArc + .5 : flatV;
  return { u: theta / arc + .5, v: projectedV };
}

export function edgeOpacity(u, v, feather = 0.018) {
  if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
  const edge = Math.min(u, v, 1 - u, 1 - v);
  return smoothstep(0, Math.max(1e-6, feather), edge);
}

export function fitArtworkWindow(quad, pixelWidth, pixelHeight, artworkAspect) {
  const distance = (a, b) => Math.hypot((b.x - a.x) * pixelWidth, (b.y - a.y) * pixelHeight);
  const physicalWidth = (distance(quad[0], quad[1]) + distance(quad[3], quad[2])) / 2;
  const physicalHeight = (distance(quad[0], quad[3]) + distance(quad[1], quad[2])) / 2;
  const surfaceAspect = physicalWidth / Math.max(1e-6, physicalHeight);
  const safeArtworkAspect = Math.max(1e-6, Number.isFinite(artworkAspect) ? artworkAspect : 1);
  let width = 1;
  let height = 1;
  if (safeArtworkAspect > surfaceAspect) height = surfaceAspect / safeArtworkAspect;
  else width = safeArtworkAspect / surfaceAspect;
  return {
    uMin: (1 - width) / 2,
    uMax: (1 + width) / 2,
    vMin: (1 - height) / 2,
    vMax: (1 + height) / 2,
  };
}

export function samplePremultipliedBilinear(image, u, v) {
  const x = clamp(u, 0, 1) * (image.width - 1);
  const y = clamp(v, 0, 1) * (image.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(image.width - 1, x0 + 1);
  const y1 = Math.min(image.height - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const samples = [
    [x0, y0, (1 - tx) * (1 - ty)],
    [x1, y0, tx * (1 - ty)],
    [x0, y1, (1 - tx) * ty],
    [x1, y1, tx * ty],
  ];
  let alpha = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  for (const [sampleX, sampleY, weight] of samples) {
    const offset = (sampleY * image.width + sampleX) * 4;
    const sampleAlpha = image.data[offset + 3] / 255;
    const alphaWeight = sampleAlpha * weight;
    alpha += alphaWeight;
    red += image.data[offset] * alphaWeight;
    green += image.data[offset + 1] * alphaWeight;
    blue += image.data[offset + 2] * alphaWeight;
  }
  if (alpha <= 1e-8) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: byte(red / alpha),
    g: byte(green / alpha),
    b: byte(blue / alpha),
    a: byte(alpha * 255),
  };
}

function smoothstep(minimum, maximum, value) {
  const t = clamp((value - minimum) / (maximum - minimum), 0, 1);
  return t * t * (3 - 2 * t);
}

function byte(value) {
  return Math.round(clamp(value, 0, 255));
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}
