import type { Placement } from '../../shared/types';

export const PRINT_ZONES: Readonly<Record<'tshirt' | 'sweatshirt' | 'hoodie' | 'mug' | 'tote' | 'poster', Readonly<Record<'front' | 'back', Readonly<Omit<Placement, 'rotation'>>>>>>;
export const PRINT_SURFACE_DIMENSIONS: Readonly<Record<'tshirt' | 'sweatshirt' | 'hoodie' | 'mug' | 'tote', Readonly<{ width: number; height: number }>>>;
export function mapPlacementToPrintZone(kind: keyof typeof PRINT_ZONES, view: 'front' | 'back', placement: Placement, aspect?: number): Placement;
export function fitPrintCanvasToZone(kind: keyof typeof PRINT_ZONES, view: 'front' | 'back', outputAspect?: number): Placement;

export function rotatedExtents(width: number, height: number, rotation: number, aspect?: number): { x: number; y: number };
export function constrainPlacement(input: Placement, aspect?: number): Placement;
export function placementCorners(placement: Placement, aspect?: number): Array<{ x: number; y: number }>;
export function isPlacementContained(placement: Placement, aspect?: number): boolean;
export function centerPlacement(placement: Placement, aspect?: number): Placement;
export function fitArtworkPlacement(sourceWidth: number, sourceHeight: number, outputWidth: number, outputHeight: number, rotation?: number): Placement;
export function getExportPlan(placement: Placement, width: number, height: number): {
  outputWidth: number;
  outputHeight: number;
  centerX: number;
  centerY: number;
  drawWidth: number;
  drawHeight: number;
  rotationRadians: number;
};
export function drawFlatArtwork(
  context: Pick<CanvasRenderingContext2D, 'save' | 'translate' | 'rotate' | 'drawImage' | 'restore'>,
  image: CanvasImageSource,
  placement: Placement,
  width: number,
  height: number,
): ReturnType<typeof getExportPlan>;
export function textLineOffset(lineWidth: number, blockWidth: number, align: 'left' | 'center' | 'right'): number;
