import type {Layer,Placement,PrintSurface,PrintZone,ProductCatalog,ProductKind,SurfaceLayout} from './types';
export function getPrintableRect(surface:PrintSurface):{x:number;y:number;width:number;height:number};
export function constrainSurfacePlacement(placement:Placement,surface:PrintSurface):Placement;
export function resolveLayoutArtwork(layout:SurfaceLayout|undefined,colorId:string):string;

export function resolvePrintSurface(catalog:ProductCatalog|undefined,view:string,surfaceId?:string):PrintSurface|undefined;
export function resolvePrintSurfaces(catalog:ProductCatalog|undefined,view:string):PrintSurface[];
export const DEFAULT_PRINT_ZONES:Record<ProductKind,{front:PrintZone;back:PrintZone}>;
export function defaultPrintZone(kind:ProductKind,view:string):PrintZone;
export function normalizeZone(zone:unknown,kind:ProductKind,view:string):PrintZone;
export function resolveSurfaceZone(surface:PrintSurface|undefined,kind:ProductKind,view:string):PrintZone;
export function resolveSurfaceProjection(surface:PrintSurface|undefined,kind:ProductKind,view:string):{quad:NonNullable<PrintSurface['quad']>;zone?:never}|{zone:PrintZone;quad?:never};
export function zoneToQuad(zone:PrintZone):{x:number;y:number}[];
export function zoneAspect(zone:PrintZone,imageWidth:number,imageHeight:number):number;
export function fitLayer<T extends {x:number;y:number;width:number;height:number;rotation:number}>(layer:T,aspect:number):T;
export function resizeLayer<T extends {x:number;y:number;width:number;height:number;rotation:number}>(base:T,mode:string,dx:number,dy:number,lockAspect?:boolean,aspect?:number):T;
export function fitResizedLayer<T extends {x:number;y:number;width:number;height:number;rotation:number}>(layer:T,base:{x:number;y:number;width:number;height:number;rotation:number},mode:string,aspect:number,lockAspect?:boolean):T;
export function layersForColor(layout:SurfaceLayout|undefined,colorId:string,productColor?:string):Layer[];
export function layerDrawsInk(layer:Layer|undefined):boolean;
export function layoutDrawsInk(layout:SurfaceLayout|undefined,surface:PrintSurface|undefined,colorId:string):boolean;
export function visualLayer(layer:Layer):Record<string,unknown>;
export function visualLayers(layers:Layer[]|undefined):Record<string,unknown>[];
export function layersFromLayout(layout:SurfaceLayout|undefined):Layer[];
export function layoutWithLayers(layout:SurfaceLayout,layers:Layer[]):SurfaceLayout;

export function resolveLayerTextColor(layer:Layer,productColor?:string):string|undefined;
export function fitLayerToSurfaces<T extends {x:number;y:number;width:number;height:number;rotation:number}>(layer:T,surfaces:PrintSurface[]):T;
