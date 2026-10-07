import type {Product, TextLayer, PrintSurface} from './types';
export const TEXT_RASTER_LIMITS: Readonly<{lines:number;dimension:number;linePixels:number;layerPixels:number;requestPixels:number}>;
export function textRasterDimensions(product:Product,surface:PrintSurface):{width:number;height:number};
export function planTextRaster(layer:TextLayer,width:number,height:number,surface:PrintSurface):{lines:string[];size:number;boxWidth:number;boxHeight:number;estimatedPixels:number};
export function assertTextRasterTotal(pixels:number):void;
export function assertRenderedTextRaster(info:{width:number;height:number},layerPixels:number,budget:{actualPixels:number}):number;
export function assertCatalogTextRasterBudget(product:Product):void;
