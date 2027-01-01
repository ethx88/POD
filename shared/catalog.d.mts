import type { Design, Product, ProductKind } from './types';
import type { ProductType } from './catalog-types';

export const MOCKUP_COMPOSITOR: 'layers-v6';
export function mockupCompositor(product: Product | undefined, compositor?: string, view?: 'front' | 'back',surfaceId?:string): string;
export const MOCKUP_PROJECTION: 'cylinder-v2';
export function mockupProjection(product: Product | undefined, projection?: string): string;

export function variantSku(productId: string, typeId: string, colorCode: string, sizeId: string): string;
export function createProductType(kind: ProductKind, id?: string, title?: string): ProductType;
export function assertCatalogLabelLimits(type: ProductType): void;
export function assertPrintPanelBudget(type: ProductType, requestedViews?: ('front' | 'back')[]): void;
export function validateProductType(type: ProductType): ProductType;
export function createCatalogProduct(type: ProductType, design: Design, options: {
  id: string;
  batchId?: string;
  colorIds?: string[];
  sizeIds?: string[];
}): Product;
export function validateCatalogProduct(product: Product): Product;
export function productHasInk(product: Product | undefined): boolean;
export function hasCatalogSnapshot(product: Product | undefined): boolean;
export function validateStoreOverrides(product: Product, storeIds?: Iterable<string>): Product;
export function duplicateProductTitle(title: string): string;
export function duplicateCatalogProduct(product: Product, options?: { id?: string; now?: string }): Product;
export function productsInBatchOf(products: Product[], product: Product | null | undefined): Product[];
export function createSeedProductTypes(): ProductType[];
export function migrateCatalog(store: {
  list(collection: string): Promise<any[]>;
  get(collection: string, id: string): Promise<any>;
  upsert(collection: string, record: any): Promise<any>;
}): Promise<void>;
