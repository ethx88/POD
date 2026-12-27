export type ProductView = 'front' | 'back';
export type SurfacePoint = { x: number; y: number };
export type SurfaceConfig = {
  kind: string;
  view: ProductView;
  templateUrl: string;
  materialLayerUrl: string;
  coverageLayerUrl: string;
  shadowLayerUrl: string;
  templateView: { x: number; y: number; width: number; height: number };
  quad: readonly SurfacePoint[];
  material: 'cloth' | 'ceramic' | 'coated-metal' | 'polymer' | 'polymer-dial' | 'paper' | 'canvas' | 'rubber';
  displacement: number;
  cylindricalArc: number;
  cylindricalSag: number;
  verticalArc: number;
  preserveSourceColor: boolean;
  occlusions: readonly (readonly SurfacePoint[])[];
};

export const PRODUCT_SURFACES: Readonly<Record<string, Readonly<Record<ProductView, SurfaceConfig>>>>;
export function normalizeView(view: unknown): ProductView;
export function getSurfaceConfig(kind: string, view?: ProductView, templateAssetRevision?: string): SurfaceConfig;
export function mapArtworkPoint(quad: readonly SurfacePoint[], u: number, v: number): SurfacePoint;
export function inverseBilinear(quad: readonly SurfacePoint[], x: number, y: number): { u: number; v: number } | null;
export function edgeOpacity(u: number, v: number, feather?: number): number;
export function fitArtworkWindow(
  quad: readonly SurfacePoint[],
  pixelWidth: number,
  pixelHeight: number,
  artworkAspect: number,
): { uMin: number; uMax: number; vMin: number; vMax: number };
export function samplePremultipliedBilinear(
  image: { data: Uint8ClampedArray; width: number; height: number },
  u: number,
  v: number,
): { r: number; g: number; b: number; a: number };

export function inverseSurfaceProjection(u: number, v: number, arc?: number, sag?: number, verticalArc?: number): { u: number; v: number };
