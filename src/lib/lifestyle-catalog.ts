import type {CatalogLifestyleRecipe, Product} from '../../shared/types';
import {MOCKUP_COMPOSITOR, hasCatalogSnapshot} from '../../shared/catalog.mjs';
import {hasValidCalendarMockupPage, LIFESTYLE_PROJECTION} from '../../shared/mockup-readiness.mjs';
import {layoutDrawsInk, resolveLayoutArtwork, resolvePrintSurface} from '../../shared/print-layout.mjs';
import {renderCatalogArtwork} from './product-mockup';
import {loadMockupImage} from './mockup-renderer';
import {constrainPlacement, drawFlatArtwork} from '../editor/geometry.mjs';

export function lifestyleSurface(product: Product, view: 'front'|'back', surfaceId?: string) {
  if (!hasCatalogSnapshot(product)) throw new Error('Catalog đã lưu cần sửa dữ liệu rõ ràng.');
  const savedId = product.catalog!.selectedSurfaceId;
  const selected = product.catalog!.typeSnapshot.surfaces.find(item => item.id === savedId);
  if (savedId != null && !selected) throw new Error('Vùng in đã chọn không tồn tại.');
  const owner = resolvePrintSurface(product.catalog, view, selected?.views.includes(view) ? selected.id : undefined);
  const surface = resolvePrintSurface(product.catalog, view, surfaceId ?? owner?.id);
  if (!hasValidCalendarMockupPage({view, surfaceId: surface?.id, product})) throw new Error('Lịch cần chọn một trang hợp lệ ở mặt trước.');
  const layout = product.catalog?.layouts.find(item => item.surfaceId === surface?.id);
  const fallback = !layout && surface != null && surface.id === owner?.id;
  const fallbackUrl = view === 'back' ? product.backArtworkUrl : product.artworkUrl;
  return {surface, layout, fallback, hasInk: layout ? layoutDrawsInk(layout, surface, product.catalog?.selectedColorId ?? '') : fallback && !!fallbackUrl};
}

// Reuse the exact catalog print stack, then project only the selected view of a wrap.
// This intentionally excludes template photographs, optical maps and native coverage.
export async function prepareCatalogLifestyleArtwork(product: Product, view: 'front'|'back', surfaceId?: string) {
  const {surface, layout, hasInk} = lifestyleSurface(product, view, surfaceId);
  if (!product.catalog || !surface || !hasInk) throw new Error('Bề mặt đã chọn chưa có lớp thiết kế để ghép lifestyle.');
  const url = layout ? resolveLayoutArtwork(layout, product.catalog.selectedColorId) : (view === 'back' ? product.backArtworkUrl ?? '' : product.artworkUrl);
  const image = !layout?.layers?.length && url ? await loadMockupImage(url) : undefined;
  const variant = product.catalog.variants.find(item => item.colorId === product.catalog!.selectedColorId && item.sizeId === product.catalog!.selectedSizeId);
  const full = document.createElement('canvas');
  const pixels = layout ? await renderCatalogArtwork(image, layout, surface, product.catalog.selectedColorId, true, false, variant?.colorHex ?? product.color) : undefined;
  const safeWidth = Math.max(1, Math.round(product.exportWidth ?? 1800)), safeHeight = Math.max(1, Math.round(product.exportHeight ?? 2400));
  const scale = Math.min(1, 1200 / Math.max(safeWidth, safeHeight));
  full.width = pixels?.width ?? Math.max(1, Math.round(safeWidth * scale)); full.height = pixels?.height ?? Math.max(1, Math.round(safeHeight * scale));
  const context = full.getContext('2d');
  if (!context) throw new Error('Không thể chuẩn bị vùng in.');
  if (pixels) context.putImageData(pixels, 0, 0);
  else {
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
    drawFlatArtwork(context, image!, constrainPlacement(view === 'back' ? product.backPlacement ?? product.placement : product.placement, safeWidth / safeHeight), full.width, full.height);
  }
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
