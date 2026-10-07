import type {Layer, PrintSurface, ProductCatalog} from './types';
export function normalizeCalendarYear(year?:number):number;
export function createCalendarSurfaces(year?:number):PrintSurface[];
export function calendarPageOrder(surfaces:PrintSurface[]):PrintSurface[];
export function calendarDates(year:number,month:number):{day:number;column:number;row:number}[];
export function createCalendarLayers(surface:PrintSurface,year?:number,artworkUrl?:string,designId?:string):Layer[];
export function updateCalendarYear(catalog:ProductCatalog,year:number,artworkUrl?:string,designId?:string):ProductCatalog;
