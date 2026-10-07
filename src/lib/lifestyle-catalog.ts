import type {CatalogLifestyleRecipe, Product} from '../../shared/types';
import {MOCKUP_COMPOSITOR} from '../../shared/catalog.mjs';
import {hasValidCalendarMockupPage, LIFESTYLE_PROJECTION} from '../../shared/mockup-readiness.mjs';
import {layoutDrawsInk, resolveLayoutArtwork, resolvePrintSurface} from '../../shared/print-layout.mjs';
import {renderCatalogArtwork} from './product-mockup';
import {loadMockupImage} from './mockup-renderer';

export function lifestyleSurface(product: Product, view: 'front'|'back', surfaceId?: string) {
  const selected = product.catalog?.typeSnapshot.surfaces.find(item => item.id === product.catalog?.selectedSurfaceId && item.views.includes(view));
  const surface = resolvePrintSurface(product.catalog, view, surfaceId ?? selected?.id);
  if (!hasValidCalendarMockupPage({view, surfaceId: surface?.id, product})) throw new Error('Lịch cần chọn một trang hợp lệ ở mặt trước.');
  const layout = product.catalog?.layouts.find(item => item.surfaceId === surface?.id);
  return {surface, layout, hasInk: layoutDrawsInk(layout, surface, product.catalog?.selectedColorId ?? '')};
}

// Reuse the exact catalog print stack, then project only the selected view of a wrap.
// This intentionally excludes template photographs, optical maps and native coverage.
export async function prepareCatalogLifestyleArtwork(product: Product, view: 'front'|'back', surfaceId?: string) {
  const {surface, layout, hasInk} = lifestyleSurface(product, view, surfaceId);
  if (!product.catalog || !surface || !layout || !hasInk) throw new Error('Bề mặt đã chọn chưa có lớp thiết kế để ghép lifestyle.');
  const url = resolveLayoutArtwork(layout, product.catalog.selectedColorId);
  const image = !layout.layers?.length && url ? await loadMockupImage(url) : undefined;
  const variant = product.catalog.variants.find(item => item.colorId === product.catalog!.selectedColorId && item.sizeId === product.catalog!.selectedSizeId);
  const pixels = await renderCatalogArtwork(image, layout, surface, product.catalog.selectedColorId, true, false, variant?.colorHex ?? product.color);
  const full = document.createElement('canvas');
  full.width = pixels.width; full.height = pixels.height;
  const context = full.getContext('2d');
  if (!context) throw new Error('Không thể chuẩn bị vùng in.');
  context.putImageData(pixels, 0, 0);
  if (surface.kind !== 'wrap') return {image: full, width: full.width, height: full.height};
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(full.width / 2)); canvas.height = full.height;
  const crop = canvas.getContext('2d');
  if (!crop) throw new Error('Không thể chuẩn bị vùng in.');
  crop.drawImage(full, view === 'front' ? 0 : full.width / 2, 0, full.width / 2, full.height, 0, 0, canvas.width, canvas.height);
  return {image: canvas, width: canvas.width, height: canvas.height};
}

export function createCatalogLifestyleRecipe(product: Product, view: 'front'|'back', composition: Omit<CatalogLifestyleRecipe, 'version'|'compositor'|'projection'|'view'|'product'|'surfaceId'>, surfaceId?: string): CatalogLifestyleRecipe {
  const {surface} = lifestyleSurface(product, view, surfaceId);
  if (!surface) throw new Error('Vùng in đã chọn không tồn tại.');
  return structuredClone({...composition, version: 1, compositor: MOCKUP_COMPOSITOR, projection: LIFESTYLE_PROJECTION, surfaceId: surface.id, view, product});
}
