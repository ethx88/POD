import type {AppState, CatalogLifestyleRecipe, Mockup, Product} from './types';

export const CURRENT_MOCKUP_RECIPE_REVISION: 'native-alpha-v4';
export const LIFESTYLE_PROJECTION: 'lifestyle-quad-v1';
export function hasValidCalendarMockupPage(recipe: {view:string; surfaceId?:string; product?:Product}, product?:Product): boolean;
export function catalogLifestyleVisualState(product: Product, recipe: CatalogLifestyleRecipe): unknown;
export function stableVisualValue(value: unknown): unknown;
export function catalogVisualState(product: Product, recipeRevision: string, view: 'front' | 'back', compositor: string, projection: string, surfaceId?: string): unknown;
export function legacyVisualState(product: Product, recipeRevision: string, view: 'front' | 'back', projection: string): unknown;
export function catalogMockupVariants(mockup: Mockup, product: Product): {colorId: string; variantIds: string[]; visualKey: string};
export function isCurrentApprovedMockup(mockup: Mockup, product: Product): boolean;
/** Tests ink in the immutable recipe variant and its native panels or pinned Lifestyle/calendar surface. */
export function mockupDrawsInk(mockup: Mockup, product: Product): boolean;
export function countCurrentApprovedMockups(product: Product, mockups: Mockup[], approvals?: AppState['mockupApprovals']): number;
