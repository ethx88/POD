import type {Layer, Placement, ProductKind} from './types';
export type PrintZone = [number, number, number, number];
export interface CatalogColor {id:string; name:string; hex:string; code:string;}
export interface CatalogSize {surfaceOverrides?:Record<string,{widthMm:number;heightMm:number}>; id:string; name:string; cost:number|null; price:number;}
export interface CatalogCombination {colorId:string; sizeId:string; enabled:boolean; cost?:number|null; price?:number;}
export interface PrintSurface {
  id:string; name:string; kind:'flat'|'wrap'; widthMm:number; heightMm:number; dpi:number;
  safeInsetMm:number; handleGapMm:number; views:('front'|'back')[];
  quad?:{x:number;y:number}[]; zone?:PrintZone;
  pageRole?:'cover'|'month'; month?:number;
}
export interface ProductType {
  id:string; title:string; kind:ProductKind; description:string; material:string;
  status:'draft'|'ready'|'archived'; revision:number; createdAt:string; updatedAt:string;
  currency:string; sizeLabel:string; colors:CatalogColor[]; sizes:CatalogSize[];
  combinations:CatalogCombination[]; surfaces:PrintSurface[];
  templateKind:ProductKind; templateRevision:string; templateAssetRevision?:'pet-bowl-r2'; defaultBackground:string;
  legacyProductId?:string;
  calendarYear?:number;
}
export interface CatalogVariant {
  id:string; colorId:string; sizeId:string; colorName:string; colorHex:string; sizeName:string;
  sku:string; enabled:boolean; cost:number|null; price:number; priceOverride?:boolean;
}
export interface SurfaceLayout {surfaceId:string; colorArtworks?:Record<string,string>; artworkUrl:string; designId?:string; placement:Placement; mode?:'single'|'opposed'|'continuous'; secondaryArtworkUrl?:string; secondaryPlacement?:Placement; layers?:Layer[];}
export interface ProductCatalog {
  version:1; typeId:string; typeRevision:number; typeSnapshot:ProductType;
  designVersion:number; variants:CatalogVariant[]; layouts:SurfaceLayout[];
  selectedColorId:string; selectedSizeId:string; selectedSurfaceId?:string; batchId?:string;
}
