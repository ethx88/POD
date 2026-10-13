import type {ProductKind} from './types';
export interface GenericProductProfile {title:string;material:string;profile:string;price:number;sizes:string[];surface:number[];views:('front'|'back')[];wrap?:boolean;sizeLabel?:string;dpi?:number;}
export const NEW_PRODUCT_PROFILES: Readonly<Partial<Record<ProductKind,GenericProductProfile>>>;
export const EXISTING_PRODUCT_KINDS: readonly ProductKind[];
export const NEW_PRODUCT_KINDS: readonly ProductKind[];
export const PRODUCT_KINDS: readonly ProductKind[];
export const PHOTO_PRODUCT_KINDS: readonly ProductKind[];
export const WRAP_PRODUCT_KINDS: readonly ProductKind[];
