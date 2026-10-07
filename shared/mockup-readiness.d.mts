import type {AppState, Mockup, Product} from './types';

export const CURRENT_MOCKUP_RECIPE_REVISION: 'native-alpha-v4';
export function stableVisualValue(value: unknown): unknown;
export function catalogVisualState(product: Product, recipeRevision: string, view: 'front' | 'back', compositor: string, projection: string, surfaceId?: string): unknown;
export function legacyVisualState(product: Product, recipeRevision: string, view: 'front' | 'back', projection: string): unknown;
export function catalogMockupVariants(mockup: Mockup, product: Product): {colorId: string; variantIds: string[]; visualKey: string};
export function isCurrentApprovedMockup(mockup: Mockup, product: Product): boolean;
export function countCurrentApprovedMockups(product: Product, mockups: Mockup[], approvals?: AppState['mockupApprovals']): number;
