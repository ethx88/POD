import type {ProductCatalog, ProductType} from './catalog-types';
import {NEW_PRODUCT_PROFILES} from './product-kinds.mjs';
export type {PrintZone} from './catalog-types';
export type {ProductCatalog, ProductType, CatalogColor, CatalogSize, CatalogCombination, CatalogVariant, PrintSurface, SurfaceLayout} from './catalog-types';
export type ProductKind = 'tshirt' | 'sweatshirt' | 'hoodie' | 'mug' | 'tote' | 'poster' |
  'pillow' | 'blanket' | 'tumbler' | 'water-bottle' | 'mousepad' | 'notebook' |
  'phone-case' | 'cap' | 'apron' | 'towel' | 'doormat' | 'coaster' | 'canvas' |
  'ornament' | 'cosmetic-pouch' | 'backpack' | 'socks' | 'calendar' | 'bucket-hat' | 'pet-bowl' |
  'pet-food-mat' | 'garden-kneeling-pad' | 'guitar-strap' | 'saddle-cover' | 'oven-mitt' |
  'luggage-strap' | 'dice-tray' | 'burp-cloth' | 'seat-belt-pad' | 'bath-mat' |
  'book-sleeve' | 'yoga-mat' | 'picnic-blanket' | 'pen-holder' | 'camera-neck-strap' |
  'needle-case' | 'sleep-mask' | 'wine-tote' | 'golf-towel' | 'key-rack' |
  'tree-skirt' | 'slide-sandals' | 'scrunchie' | 'wall-clock' | 'laundry-hamper';
export interface Placement { x:number; y:number; width:number; height:number; rotation:number }
export interface LayerBase { id:string; name:string; visible:boolean; locked:boolean; x:number; y:number; width:number; height:number; rotation:number }
export interface ImageLayer extends LayerBase { type:'image'; src:string; designId?:string }
export interface TextLayer extends LayerBase { type:'text'; autoContrast?:boolean; text:string; font:string; weight:400|600|700; sizePt:number; color:string; align:'left'|'center'|'right'; tracking:number }
export type Layer = ImageLayer | TextLayer;
export interface Design { id:string; title:string; imageUrl:string; createdAt:string; tags:string[]; source?:string; prompt?:string; version?:number }
export interface CustomSlot { id:string; label:string; type:'text'|'image'; required:boolean; x:number; y:number; width:number; height:number; fontSize?:number; color?:string; maxLength?:number; fit?:'contain'|'cover'; }
export interface Product { templateAssetRevision?:'pet-bowl-r2'; storeOverrides?:Record<string,{title?:string;description?:string;descriptionHtml?:string;currency:string;prices:Record<string,number>}>; catalog?:ProductCatalog; revision?:number; id:string; title:string; kind:ProductKind; color:string; mockupBackgroundColor?:string; price:number; artworkUrl:string; designId?:string; placement:Placement; createdAt:string; status:'draft'|'ready'|'synced'; description?:string; descriptionHtml?:string; tags?:string[]; sizes?:string[]; slots?:CustomSlot[]; exportWidth?:number; exportHeight?:number; backArtworkUrl?:string; backPlacement?:Placement; }
export interface PromptTemplate { id:string; title:string; category:string; prompt:string; version:number; variables?:string[]; createdAt:string }
export interface Store { id:string; name:string; domain:string; authMode?:'token'|'client_credentials'; clientId?:string; hasSecret?:boolean; needsReconnect?:boolean; connected?:boolean; lastSync?:string; error?:string }
export interface Connection { id:string; name:string; provider:'openai'|'anthropic'|'codex-acp'|'claude-acp'; model?:string; command?:string; args?:string[]; hasSecret?:boolean; needsReconnect?:boolean; connected?:boolean; error?:string }
export interface AgentCommand { name:string; prefix:'/'|'$'; description?:string; hint?:string }
export interface JobBlock { type:'thinking'|'text'; text:string; startedAt?:number; durationMs?:number }
export interface Job { id:string; kind:string; status:'queued'|'running'|'succeeded'|'failed'|'cancelled'|'interrupted'; prompt:string; output?:string; blocks?:JobBlock[]; progress?:string; error?:string; assetUrl?:string; createdAt:string; connectionId?:string }
export interface Order { id:string; name:string; storeId:string; createdAt:string; total?:string; currency?:string; financialStatus?:string; fulfillmentStatus?:string; lineItems?:unknown[]; lineItemsIncomplete?:boolean; reviewStatus?:string }
export interface MockupRecipe { version:1|2; backgroundUrl:string; backgroundName?:string; maskUrl?:string; quad:[{x:number;y:number},{x:number;y:number},{x:number;y:number},{x:number;y:number}]; texture:number; shadow:number; opacity:number; displacement:number; productSnapshot:{title:string;artworkUrl:string;placement:Placement;exportWidth?:number;exportHeight?:number} }
export type MockupTemplateRecipe = {version:1;view:'front'|'back';product:Product}|{version:2;templateRevision:'native-alpha-v3'|'native-alpha-v4';compositor?:string;projection?:string;surfaceId?:string;view:'front'|'back';product:Product};
export interface CatalogLifestyleRecipe extends Omit<MockupRecipe, 'version'|'productSnapshot'> {version:1; compositor:string; projection:'lifestyle-quad-v1'; fallbackRasterization?:'physical-panel-v1'; surfaceId?:string; view:'front'|'back'; product:Product}
export interface Mockup { id:string; title:string; productId:string; imageUrl:string; createdAt:string; source?:string; status?:'draft'|'approved'|'ready'; recipe?:MockupRecipe; templateRecipe?:MockupTemplateRecipe; lifestyleRecipe?:CatalogLifestyleRecipe }
export interface AppState { mockupApprovals?:{productId:string;productRevision:number;mockupIds:string[]}[]; listingSummaries?:{productId:string;storeId:string;remoteProductId?:string;status:string;syncedAt?:string}[]; productTypes:ProductType[]; designs:Design[]; products:Product[]; templates:PromptTemplate[]; stores:Store[]; connections:Connection[]; orders:Order[]; jobs:Job[]; mockups:Mockup[] }
export const INITIAL_PLACEMENT:Placement = {x:.2,y:.2,width:.6,height:.6,rotation:0};
export const PRODUCT_LABELS:Record<ProductKind,string>={
  tshirt:'Áo thun',sweatshirt:'Sweatshirt',hoodie:'Hoodie',mug:'Cốc',tote:'Tote',poster:'Poster',
  ...Object.fromEntries(Object.entries(NEW_PRODUCT_PROFILES).map(([kind, profile]) => [kind, profile.title])),
} as Record<ProductKind,string>;
