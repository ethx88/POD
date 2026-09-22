import { NEW_PRODUCT_KINDS, NEW_PRODUCT_PROFILES } from '../../shared/product-kinds.mjs';
import { newPrintZones } from '../../shared/product-print-calibration.mjs';

const EPSILON = 1e-6;

function printZone([x0, y0, x1, y1]) {
  return Object.freeze({x: x0, y: y0, width: x1 - x0, height: y1 - y0});
}

const calibratedNewZones = newPrintZones();
const NEW_PRINT_ZONES = Object.fromEntries(NEW_PRODUCT_KINDS.flatMap(kind => {
  const views = calibratedNewZones[kind];
  return views ? [[kind, Object.freeze(Object.fromEntries(Object.entries(views).map(([view, zone]) => [view, printZone(zone)])))]] : [];
}));

export const PRINT_ZONES = Object.freeze({
  tshirt: Object.freeze({ front: Object.freeze({ x: 0.2, y: 0.2, width: 0.6, height: 0.62 }), back: Object.freeze({ x: 0.2, y: 0.18, width: 0.6, height: 0.64 }) }),
  sweatshirt: Object.freeze({ front: Object.freeze({ x: 0.21, y: 0.2, width: 0.58, height: 0.6 }), back: Object.freeze({ x: 0.2, y: 0.18, width: 0.6, height: 0.62 }) }),
  hoodie: Object.freeze({ front: Object.freeze({ x: 0.22, y: 0.2, width: 0.56, height: 0.42 }), back: Object.freeze({ x: 0.2, y: 0.18, width: 0.6, height: 0.62 }) }),
  mug: Object.freeze({ front: Object.freeze({ x: 0.06, y: 0.15, width: 0.88, height: 0.7 }), back: Object.freeze({ x: 0.06, y: 0.15, width: 0.88, height: 0.7 }) }),
  tote: Object.freeze({ front: Object.freeze({ x: 0.15, y: 0.2, width: 0.7, height: 0.62 }), back: Object.freeze({ x: 0.15, y: 0.2, width: 0.7, height: 0.62 }) }),
  poster: Object.freeze({ front: Object.freeze({ x: 0, y: 0, width: 1, height: 1 }), back: Object.freeze({ x: 0, y: 0, width: 1, height: 1 }) }),
  ...NEW_PRINT_ZONES,
});

export const PRINT_SURFACE_DIMENSIONS = Object.freeze({
  tshirt: Object.freeze({ width: 2.48, height: 3.64 }),
  sweatshirt: Object.freeze({ width: 2.95, height: 3.05 }),
  hoodie: Object.freeze({ width: 2.95, height: 3.05 }),
  mug: Object.freeze({ width: Math.PI * 1.35, height: 2.91 }),
  tote: Object.freeze({ width: 2.56, height: 2.85 }),
  poster: Object.freeze({ width: 297, height: 420 }),
  ...Object.fromEntries(Object.entries(NEW_PRODUCT_PROFILES).map(([kind, profile]) => [kind, Object.freeze({width: profile.surface[0], height: profile.surface[1]})])),
});

export function mapPlacementToPrintZone(kind, view, placement, aspect = 1) {
  const zone = PRINT_ZONES[kind]?.[view] ?? PRINT_ZONES.tshirt.front;
  const constrained = constrainPlacement(placement, aspect);
  return {
    x: zone.x + constrained.x * zone.width,
    y: zone.y + constrained.y * zone.height,
    width: constrained.width * zone.width,
    height: constrained.height * zone.height,
    rotation: constrained.rotation,
  };
}

export function fitPrintCanvasToZone(kind, view, outputAspect = 1) {
  const zone = PRINT_ZONES[kind]?.[view] ?? PRINT_ZONES.tshirt.front;
  if (kind === 'poster') return { ...zone, rotation: 0 };
  const surface = PRINT_SURFACE_DIMENSIONS[kind] ?? PRINT_SURFACE_DIMENSIONS.tshirt;
  const safeOutputAspect = Math.max(EPSILON, finite(outputAspect, 1));
  const targetUvAspect = safeOutputAspect / (surface.width / surface.height);
  let width = zone.width;
  let height = width / targetUvAspect;
  if (height > zone.height) {
    height = zone.height;
    width = height * targetUvAspect;
  }
  return {
    x: zone.x + (zone.width - width) / 2,
    y: zone.y + (zone.height - height) / 2,
    width,
    height,
    rotation: 0,
  };
}

export function rotatedExtents(width, height, rotation, aspect = 1) {
  const radians = (rotation * Math.PI) / 180;
  const cosine = Math.abs(Math.cos(radians));
  const sine = Math.abs(Math.sin(radians));
  const safeAspect = Math.max(EPSILON, finite(aspect, 1));
  return {
    x: (width * cosine + (height * sine) / safeAspect) / 2,
    y: (width * sine * safeAspect + height * cosine) / 2,
  };
}

export function constrainPlacement(input, aspect = 1) {
  let width = clamp(finite(input.width, 0.6), 0.02, 1);
  let height = clamp(finite(input.height, 0.6), 0.02, 1);
  const rotation = normalizeAngle(finite(input.rotation, 0));
  const safeAspect = Math.max(EPSILON, finite(aspect, 1));
  let extents = rotatedExtents(width, height, rotation, safeAspect);
  const fit = Math.min(1, 0.5 / Math.max(extents.x, EPSILON), 0.5 / Math.max(extents.y, EPSILON));
  width *= fit;
  height *= fit;
  extents = rotatedExtents(width, height, rotation, safeAspect);

  const requestedCenterX = finite(input.x, 0.5 - width / 2) + width / 2;
  const requestedCenterY = finite(input.y, 0.5 - height / 2) + height / 2;
  const centerX = clamp(requestedCenterX, extents.x, 1 - extents.x);
  const centerY = clamp(requestedCenterY, extents.y, 1 - extents.y);

  return {
    x: round(centerX - width / 2),
    y: round(centerY - height / 2),
    width: round(width),
    height: round(height),
    rotation: round(rotation),
  };
}

export function placementCorners(placement, aspect = 1) {
  const centerX = placement.x + placement.width / 2;
  const centerY = placement.y + placement.height / 2;
  const radians = (placement.rotation * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const safeAspect = Math.max(EPSILON, finite(aspect, 1));
  return [
    [-placement.width / 2, -placement.height / 2],
    [placement.width / 2, -placement.height / 2],
    [placement.width / 2, placement.height / 2],
    [-placement.width / 2, placement.height / 2],
  ].map(([x, y]) => ({
    x: centerX + x * cosine - (y * sine) / safeAspect,
    y: centerY + x * sine * safeAspect + y * cosine,
  }));
}

export function isPlacementContained(placement, aspect = 1) {
  return placementCorners(placement, aspect).every(({ x, y }) =>
    x >= -EPSILON && x <= 1 + EPSILON && y >= -EPSILON && y <= 1 + EPSILON,
  );
}

export function centerPlacement(placement, aspect = 1) {
  return constrainPlacement({
    ...placement,
    x: 0.5 - placement.width / 2,
    y: 0.5 - placement.height / 2,
  }, aspect);
}

export function fitArtworkPlacement(sourceWidth, sourceHeight, outputWidth, outputHeight, rotation = 0) {
  const sourceAspect = Math.max(EPSILON, finite(sourceWidth, 1) / Math.max(EPSILON, finite(sourceHeight, 1)));
  const outputAspect = Math.max(EPSILON, finite(outputWidth, 1) / Math.max(EPSILON, finite(outputHeight, 1)));
  const normalizedAspect = sourceAspect / outputAspect;
  const width = normalizedAspect >= 1 ? 0.72 : 0.72 * normalizedAspect;
  const height = normalizedAspect >= 1 ? 0.72 / normalizedAspect : 0.72;
  return constrainPlacement({ x: 0.5 - width / 2, y: 0.5 - height / 2, width, height, rotation }, outputAspect);
}

export function getExportPlan(placement, width, height) {
  const outputWidth = Math.max(1, Math.round(finite(width, 1800)));
  const outputHeight = Math.max(1, Math.round(finite(height, 2400)));
  const constrained = constrainPlacement(placement, outputWidth / outputHeight);
  return {
    outputWidth,
    outputHeight,
    centerX: (constrained.x + constrained.width / 2) * outputWidth,
    centerY: (constrained.y + constrained.height / 2) * outputHeight,
    drawWidth: constrained.width * outputWidth,
    drawHeight: constrained.height * outputHeight,
    rotationRadians: (constrained.rotation * Math.PI) / 180,
  };
}

export function drawFlatArtwork(context, image, placement, width, height) {
  const plan = getExportPlan(placement, width, height);
  context.save();
  context.translate(plan.centerX, plan.centerY);
  context.rotate(plan.rotationRadians);
  context.drawImage(image, -plan.drawWidth / 2, -plan.drawHeight / 2, plan.drawWidth, plan.drawHeight);
  context.restore();
  return plan;
}

// The editor stage lays a text layer out as a flex item centered in its box, so the block of lines sits in the
// middle of the box however the lines are aligned, and align only places each line inside that block. A renderer
// that anchors a line to the edge of the box instead moves the text away from the place the user approved.
export function textLineOffset(lineWidth, blockWidth, align) {
  if (align === 'center') return -lineWidth / 2;
  if (align === 'right') return blockWidth / 2 - lineWidth;
  return -blockWidth / 2;
}

function finite(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeAngle(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

function round(value) {
  return Math.round(value * 1e6) / 1e6;
}
