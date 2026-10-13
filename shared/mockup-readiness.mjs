import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, mockupCompositor, mockupProjection, hasCatalogSnapshot} from './catalog.mjs';
import {layersForColor, layoutDrawsInk, resolvePrintSurface, visualLayers} from './print-layout.mjs';

export const CURRENT_MOCKUP_RECIPE_REVISION = 'native-alpha-v4';
export const LIFESTYLE_PROJECTION = 'lifestyle-quad-v1';

export function stableVisualValue(value) {
  if (Array.isArray(value)) return value.map(stableVisualValue);
  if (!value || typeof value !== 'object') return value;
  const ignored = new Set(['title', 'name', 'description', 'material', 'status', 'revision', 'createdAt', 'updatedAt', 'currency', 'price', 'cost', 'sku']);
  return Object.fromEntries(Object.keys(value).filter(key => !ignored.has(key)).sort().map(key => [key, stableVisualValue(value[key])]));
}

export function catalogVisualState(product, recipeRevision, view, compositor, projection, surfaceId) {
  const catalog = product.catalog;
  if (!hasCatalogSnapshot(product)) return null;
  const snapshot = catalog.typeSnapshot || {};
  const color = (snapshot.colors || []).find(item => item.id === catalog.selectedColorId);
  // The renderer reads the size through the resolved print zone. Sizes that paint the same pixels may share
  // approved media; syncCatalogMedia assigns different geometry only to its matching variants.
  const variant = (catalog.variants || []).find(item => item.colorId === catalog.selectedColorId && item.sizeId === catalog.selectedSizeId);
  if (surfaceId && !(snapshot.surfaces || []).some(panel => panel.id === surfaceId && panel.views.includes(view))) {
    throw preflightError('Mockup is missing its selected print panel.');
  }
  const selected = resolvePrintSurface(catalog, view, surfaceId);
  const panels = nativePrintPanels(product, view, surfaceId);
  // The renderer skips panels that put no ink on the product. Keep the single-panel
  // signature shape when an added peer is blank, and retain the draw order of inked peers.
  const drawn = panels.filter(panel => panelDrawsInk(product, panel, selected, view));
  const visibleSurfaces = drawn.length ? drawn : (selected ? [selected] : []);
  const surface = visibleSurfaces[0];
  const layouts = visibleSurfaces.flatMap(panel => {
    const layout = (catalog.layouts || []).find(item => item.surfaceId === panel.id);
    if (!layout) return [];
    const surface = panel;
    // Once a layout carries layers the compositor draws those and never reads the artwork URL of the layout,
    // which layoutWithLayers keeps in sync with the first image layer even when that layer draws nothing.
    const layered = !!layout.layers?.length;
    const layers = visualLayers(layersForColor(layout, catalog.selectedColorId, variant?.colorHex ?? product.color));
    const artworkUrl = layered ? '' : (layout.colorArtworks?.[catalog.selectedColorId] ?? layout.artworkUrl ?? '');
    const drawsPrimary = layered ? layers.length > 0 : !!artworkUrl;
    // An opposed wrap repeats what the layout draws half a turn away unless it carries a second artwork of its
    // own. With nothing drawn there is nothing to repeat, so the mode changes no pixel at all. Only that second
    // artwork reads a placement, and only when it has none does it fall back to the placement of the layout, so a
    // dormant one leaves the fingerprint.
    const opposed = surface?.kind === 'wrap' && layout.mode === 'opposed'
      && (drawsPrimary || !!layout.secondaryArtworkUrl);
    const drawsSecondary = opposed && (!!layout.secondaryArtworkUrl || !layered);
    return {
      surfaceId: layout.surfaceId,
      artworkUrl,
      placement: (drawsPrimary && !layered) || (drawsSecondary && !layout.secondaryPlacement) ? layout.placement : null,
      mode: opposed ? layout.mode : null,
      secondaryArtworkUrl: opposed ? layout.secondaryArtworkUrl ?? '' : '',
      secondaryPlacement: drawsSecondary ? layout.secondaryPlacement ?? null : null,
      layers
    };
  });
  // Each inked catalog panel uses its own physical export size. Blank peers cannot
  // affect these pixels. A selected layoutless panel instead reads the product's
  // flat artwork and placement through the same physical panel rasterization.
  const selectedLayout = (catalog.layouts || []).find(item => item.surfaceId === selected?.id);
  const drawsFlatFallback = selected && !selectedLayout && panelDrawsInk(product, selected, selected, view);
  const flat = surface && !drawsFlatFallback
    ? {exportWidth: Math.max(1, Math.round(surface.widthMm * surface.dpi / 25.4)), exportHeight: Math.max(1, Math.round(surface.heightMm * surface.dpi / 25.4))}
    : {
      exportWidth: selected ? Math.max(1, Math.round(selected.widthMm * selected.dpi / 25.4)) : product.exportWidth,
      exportHeight: selected ? Math.max(1, Math.round(selected.heightMm * selected.dpi / 25.4)) : product.exportHeight,
      flatArtworkUrl: (view === 'back' ? product.backArtworkUrl : product.artworkUrl) ?? '',
      flatPlacement: (view === 'back' ? product.backPlacement : product.placement) ?? null
    };
  return stableVisualValue({
    recipeRevision,
    compositor,
    projection,
    view,
    kind: snapshot.templateKind || product.kind,
    templateRevision: snapshot.templateRevision,
    ...(snapshot.templateAssetRevision === undefined ? {} : {templateAssetRevision: snapshot.templateAssetRevision}),
    selectedColorId: catalog.selectedColorId,
    color: color && {id: color.id, hex: color.hex},
    variant: variant && {colorId: variant.colorId, colorHex: variant.colorHex},
    surface:visibleSurfaces.length>1?visibleSurfaces:surface,
    layouts,
    mockupBackgroundColor: product.mockupBackgroundColor ?? snapshot.defaultBackground,
    ...flat
  });
}

export function legacyVisualState(product, recipeRevision, view, projection) {
  // A migrated legacy product renders the asset identity frozen in its catalog snapshot.
  const templateAssetRevision = product.catalog ? product.catalog.typeSnapshot.templateAssetRevision : product.templateAssetRevision;
  return stableVisualValue({
    recipeRevision,
    projection,
    view,
    kind: product.kind,
    ...(templateAssetRevision === undefined ? {} : {templateAssetRevision}),
    color: product.color,
    mockupBackgroundColor: product.mockupBackgroundColor,
    artworkUrl: product.artworkUrl,
    placement: product.placement,
    backArtworkUrl: product.backArtworkUrl,
    backPlacement: product.backPlacement,
    exportWidth: product.exportWidth,
    exportHeight: product.exportHeight
  });
}

export function catalogMockupVariants(mockup, product) {
  if (!hasCatalogSnapshot(product)) throw preflightError(`Product ${product.id} needs explicit catalog repair.`);
  if (mockup.lifestyleRecipe) return catalogLifestyleMockupVariants(mockup, product);
  const recipe = mockup.templateRecipe;
  const renderedProduct = recipe?.product;
  if (!recipe || !renderedProduct) throw preflightError(`Mockup ${mockup.id} is missing its visual snapshot.`);
  if (!hasValidCalendarMockupPage(recipe, product)) {
    throw preflightError(`Mockup ${mockup.id} was approved for an older calendar page. Render and approve a current mockup before Shopify sync.`);
  }
  if (renderedProduct.catalog) {
    if (!hasCatalogSnapshot(renderedProduct)) throw preflightError(`Mockup ${mockup.id} has an invalid catalog snapshot.`);
    const rendered = catalogVisualState(renderedProduct, recipe.templateRevision, recipe.view, mockupCompositor(renderedProduct, recipe.compositor, recipe.view, recipe.surfaceId), mockupProjection(renderedProduct, recipe.projection), recipe.surfaceId);
    const colorId = renderedProduct.catalog.selectedColorId;
    const visualKey = JSON.stringify(rendered);
    const variantIds = (product.catalog.variants || []).filter(variant => {
      if (!variant.enabled || variant.colorId !== colorId) return false;
      const candidate = {...product, catalog: {...product.catalog, selectedColorId: colorId, selectedSizeId: variant.sizeId}};
      const surfaceId = calendarRecipeSurface(recipe, candidate)?.id ?? recipe.surfaceId;
      return visualKey === JSON.stringify(calendarVisualIdentity(catalogVisualState(candidate, CURRENT_MOCKUP_RECIPE_REVISION, recipe.view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, surfaceId), recipe, surfaceId));
    }).map(variant => variant.id);
    if (!variantIds.length) {
      throw preflightError(`Mockup ${mockup.id} was approved for an older visual layout or no matching enabled size. Render and approve a current mockup before Shopify sync.`);
    }
    return {colorId, variantIds, visualKey};
  }
  const legacyType = product.catalog?.typeSnapshot?.legacyProductId === product.id;
  const enabledColors = [...new Set((product.catalog?.variants || []).filter(variant => variant.enabled).map(variant => variant.colorId))];
  if (legacyType && enabledColors.length === 1
    && JSON.stringify(legacyVisualState(renderedProduct, recipe.templateRevision, recipe.view, mockupProjection(renderedProduct, recipe.projection)))
      === JSON.stringify(legacyVisualState(product, CURRENT_MOCKUP_RECIPE_REVISION, recipe.view, MOCKUP_PROJECTION))) {
    const colorId = enabledColors[0];
    const visualKey = JSON.stringify(catalogVisualState(product, CURRENT_MOCKUP_RECIPE_REVISION, recipe.view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION));
    const variantIds = (product.catalog.variants || []).filter(variant => {
      if (!variant.enabled || variant.colorId !== colorId) return false;
      const candidate = {...product, catalog: {...product.catalog, selectedSizeId: variant.sizeId}};
      return visualKey === JSON.stringify(catalogVisualState(candidate, CURRENT_MOCKUP_RECIPE_REVISION, recipe.view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION));
    }).map(variant => variant.id);
    if (!variantIds.length) throw preflightError(`Mockup ${mockup.id} needs a matching enabled size before Shopify sync.`);
    return {colorId, variantIds, visualKey};
  }
  throw preflightError(`Mockup ${mockup.id} is missing a current catalog visual snapshot.`);
}

// Lifestyle projects the print stack onto a user photograph, not a native-alpha template.
// Its identity binds its own photo, mask, mesh and effects to the selected print geometry.
function isCalendarProduct(product) {
  return product?.kind === 'calendar' || product?.catalog?.typeSnapshot?.kind === 'calendar' || product?.catalog?.typeSnapshot?.templateKind === 'calendar';
}

function calendarRecipeSurface(recipe, product) {
  const frozen = recipe.product;
  if (!isCalendarProduct(frozen) || !isCalendarProduct(product) || recipe.view !== 'front'
    || typeof recipe.surfaceId !== 'string' || !recipe.surfaceId || !hasCatalogSnapshot(frozen) || !hasCatalogSnapshot(product)) return null;
  const oldType = frozen.catalog.typeSnapshot, type = product.catalog.typeSnapshot;
  if (!Number.isInteger(oldType.calendarYear) || oldType.calendarYear < 1900 || oldType.calendarYear > 9999 || oldType.calendarYear !== type.calendarYear) return null;
  const validPage = surface => surface.views.includes('front') && (surface.pageRole === 'cover'
    || (surface.pageRole === 'month' && Number.isInteger(surface.month) && surface.month >= 1 && surface.month <= 12));
  const pages = oldType.surfaces.filter(surface => surface.id === recipe.surfaceId && validPage(surface));
  const selectedId = product.catalog.selectedSurfaceId ?? type.surfaces.find(surface => surface.views.includes('front'))?.id;
  if (pages.length !== 1 || !type.surfaces.some(surface => surface.id === selectedId && validPage(surface))) return null;
  const page = pages[0];
  const samePage = surface => validPage(surface) && surface.pageRole === page.pageRole && (page.pageRole === 'cover' || surface.month === page.month);
  const matches = type.surfaces.filter(samePage);
  return oldType.surfaces.filter(samePage).length === 1 && matches.length === 1 ? matches[0] : null;
}

// Only semantic calendar page IDs differ here; every pixel-bearing field stays in the fingerprint.
function calendarVisualIdentity(visual, recipe, surfaceId) {
  if (!visual || !isCalendarProduct(recipe.product) || surfaceId === recipe.surfaceId) return visual;
  const remap = surface => surface?.id === surfaceId ? {...surface, id: recipe.surfaceId} : surface;
  return {...visual, surface: Array.isArray(visual.surface) ? visual.surface.map(remap) : remap(visual.surface),
    layouts: visual.layouts?.map(layout => layout.surfaceId === surfaceId ? {...layout, surfaceId: recipe.surfaceId} : layout)};
}

export function hasValidCalendarMockupPage(recipe, product) {
  if ([recipe.product, product].some(item => item?.catalog && !hasCatalogSnapshot(item))) return false;
  if (!isCalendarProduct(recipe.product) && !isCalendarProduct(product)) return true;
  return Boolean(calendarRecipeSurface(recipe, product === undefined ? recipe.product : product));
}

export function catalogLifestyleVisualState(product, recipe) {
  if (!hasCatalogSnapshot(product) || !hasValidCalendarMockupPage(recipe, product)) return null;
  // Recipes saved before explicit panel IDs rendered the first surface of their frozen snapshot.
  // Never borrow today's editor selection for an old saved image.
  const semanticSurface = calendarRecipeSurface(recipe, product);
  let surfaceId = semanticSurface?.id ?? recipe.surfaceId;
  try { surfaceId ??= resolvePrintSurface(recipe.product?.catalog, recipe.view)?.id; }
  catch { return null; }
  let surface;
  try { surface = resolvePrintSurface(product.catalog, recipe.view, surfaceId); }
  catch { return null; }
  if (!surface) return null;
  const catalog = product.catalog;
  // Editor selection must remain valid, but cannot transfer ownership of a saved flat URL.
  // A pinned recipe retains the fallback owner captured when its pixels were rendered.
  if (!lifestyleFallbackSurface(product, recipe.view)) return null;
  const fallback = lifestyleFallbackSurface(recipe.product, recipe.view);
  if (!fallback) return null;
  const variant = catalog.variants.find(item => item.colorId === catalog.selectedColorId && item.sizeId === catalog.selectedSizeId);
  const color = variant?.colorHex ?? product.color;
  // One user quad depicts one print panel, even when the native renderer paints other panels of this view.
  // Resolve automatic text ink with the exact variant color passed to the print compositor.
  const fallbackId = semanticSurface && fallback.id === recipe.surfaceId ? surface.id : fallback.id;
  const mayUseFallback = surface.id === fallbackId || catalog.layouts.some(layout => layout.surfaceId === surface.id);
  const capturedLayout = recipe.product.catalog.layouts.find(layout => layout.surfaceId === (recipe.surfaceId ?? surfaceId));
  // Historical flat fallback used legacy dimensions, bounds and image sampling.
  // Without an explicit rasterization marker the shared proof cannot establish pixel parity.
  // Keep the captured recipe and image, but require a new physical-panel proof.
  if (!capturedLayout && surface.id === fallbackId && recipe.fallbackRasterization !== 'physical-panel-v1') return null;

  const scoped = {...product, ...(!mayUseFallback ? {artworkUrl: '', backArtworkUrl: ''} : {}), catalog: {...catalog, selectedSurfaceId: surface.id,
    typeSnapshot: {...catalog.typeSnapshot, surfaces: catalog.typeSnapshot.surfaces.filter(item => item.id === surface.id)},
    layouts: catalog.layouts.filter(item => item.surfaceId === surface.id).map(layout => ({...layout,
      ...(layout.layers?.length ? {layers: layersForColor(layout, catalog.selectedColorId, color)} : {})}))}};
  const visual = catalogVisualState(scoped, LIFESTYLE_PROJECTION, recipe.view, MOCKUP_COMPOSITOR, LIFESTYLE_PROJECTION, surface.id);
  const {templateRevision, templateAssetRevision, mockupBackgroundColor, ...printed} = visual;
  const {quad, zone, ...physicalSurface} = printed.surface;
  printed.surface = physicalSurface;
  return stableVisualValue({printed: calendarVisualIdentity(printed, recipe, surface.id), surfaceId: semanticSurface ? recipe.surfaceId : surface.id,
    ...(catalog.typeSnapshot.kind === 'calendar' || catalog.typeSnapshot.templateKind === 'calendar' ? {calendarYear: catalog.typeSnapshot.calendarYear} : {}),
    backgroundUrl: recipe.backgroundUrl, maskUrl: recipe.maskUrl ?? '', quad: recipe.quad,
    texture: recipe.texture, shadow: recipe.shadow, opacity: recipe.opacity, displacement: recipe.displacement});
}

function catalogLifestyleMockupVariants(mockup, product) {
  const recipe = mockup.lifestyleRecipe;
  if (recipe.version !== 1 || recipe.projection !== LIFESTYLE_PROJECTION || recipe.compositor !== MOCKUP_COMPOSITOR
    || !['front', 'back'].includes(recipe.view) || !hasCatalogSnapshot(recipe.product) || recipe.product.id !== product.id
    || !validLifestyleComposition(recipe)) {
    throw preflightError(`Mockup ${mockup.id} is missing a current lifestyle visual snapshot.`);
  }
  const colorId = recipe.product.catalog.selectedColorId;
  const rendered = catalogLifestyleVisualState(recipe.product, recipe);
  if (!rendered) throw preflightError(`Mockup ${mockup.id} is missing a valid lifestyle print panel.`);
  const visualKey = JSON.stringify(rendered);
  const variantIds = (product.catalog?.variants || []).filter(variant => {
    if (!variant.enabled || variant.colorId !== colorId) return false;
    const candidate = {...product, catalog: {...product.catalog, selectedColorId: colorId, selectedSizeId: variant.sizeId}};
    return visualKey === JSON.stringify(catalogLifestyleVisualState(candidate, recipe));
  }).map(variant => variant.id);
  if (!variantIds.length) throw preflightError(`Mockup ${mockup.id} was approved for an older lifestyle layout or no matching enabled size.`);
  return {colorId, variantIds, visualKey};
}

function validLifestyleComposition(recipe) {
  if (typeof recipe.backgroundUrl !== 'string' || !recipe.backgroundUrl
    || (recipe.maskUrl !== undefined && typeof recipe.maskUrl !== 'string')
    || !['texture', 'shadow', 'opacity', 'displacement'].every(key => Number.isFinite(recipe[key]) && recipe[key] >= 0 && recipe[key] <= 100)
    || !Array.isArray(recipe.quad) || recipe.quad.length !== 4
    || !recipe.quad.every(point => point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) return false;
  let area = 0;
  const turns = recipe.quad.map((a, index) => {
    const b = recipe.quad[(index + 1) % 4], c = recipe.quad[(index + 2) % 4];
    area += a.x * b.y - b.x * a.y;
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  return Math.abs(area) / 2 >= .002 && (turns.every(turn => turn > 1e-6) || turns.every(turn => turn < -1e-6));
}

function preflightError(message) {
  return Object.assign(new Error(message), {status: 400});
}

export function isCurrentApprovedMockup(mockup, product) {
  if (product.catalog && !hasCatalogSnapshot(product)) return false;
  const frozenProduct = (mockup.lifestyleRecipe ?? mockup.templateRecipe)?.product;
  if (frozenProduct?.catalog && !hasCatalogSnapshot(frozenProduct)) return false;
  if (mockup.productId !== product.id || !mockup.imageUrl) return false;
  const migratedCanonical = product.catalog?.typeSnapshot?.legacyProductId === product.id && !!(mockup.templateRecipe || mockup.lifestyleRecipe);
  if (!migratedCanonical && Array.isArray(product.mockupIds) && !product.mockupIds.includes(mockup.id)) return false;
  if (product.catalog) {
    if (mockup.status !== 'approved') return false;
    try { return catalogMockupVariants(mockup, product).variantIds.length > 0; }
    catch (error) { if (error.status === 400) return false; throw error; }
  }
  if (!['approved', 'ready'].includes(mockup.status)) return false;
  if (mockup.lifestyleRecipe) return false;
  if (mockup.templateRecipe) {
    const recipe = mockup.templateRecipe;
    return JSON.stringify(legacyVisualState(recipe.product, recipe.templateRevision, recipe.view, mockupProjection(recipe.product, recipe.projection)))
      === JSON.stringify(legacyVisualState(product, CURRENT_MOCKUP_RECIPE_REVISION, recipe.view, MOCKUP_PROJECTION));
  }
  if (mockup.recipe) {
    const snapshot = mockup.recipe.productSnapshot;
    if (!snapshot) return false;
    return JSON.stringify(stableVisualValue({artworkUrl: snapshot.artworkUrl, placement: snapshot.placement, exportWidth: snapshot.exportWidth ?? 1800, exportHeight: snapshot.exportHeight ?? 2400}))
      === JSON.stringify(stableVisualValue({artworkUrl: product.artworkUrl, placement: product.placement, exportWidth: product.exportWidth ?? 1800, exportHeight: product.exportHeight ?? 2400}));
  }
  // Legacy ready records predate persisted recipes and retain their original readiness contract.
  return true;
}

// Native photos draw every visible panel; calendars and Lifestyle draw one pinned page/panel.
function nativePrintPanels(product, view, surfaceId) {
  const catalog = product.catalog;
  if (!catalog || !['front', 'back'].includes(view)) return [];
  const selected = resolvePrintSurface(catalog, view, surfaceId);
  if (!selected) return [];
  const snapshot = catalog.typeSnapshot || {};
  if (snapshot.kind === 'calendar' || snapshot.templateKind === 'calendar') return [selected];
  return (snapshot.surfaces || []).filter(panel => panel.views.includes(view))
    .map(panel => resolvePrintSurface(catalog, view, panel.id)).filter(Boolean);
}

function panelDrawsInk(product, panel, selected, view) {
  const catalog = product.catalog;
  const layout = (catalog.layouts || []).find(item => item.surfaceId === panel.id);
  if (layout) return layoutDrawsInk(layout, panel, catalog.selectedColorId);
  // Only the selected layoutless panel can read the legacy flat artwork fallback.
  return panel.id === selected?.id && !!(view === 'back' ? product.backArtworkUrl : product.artworkUrl);
}

function lifestyleFallbackSurface(product, view) {
  const catalog = product.catalog;
  const savedId = catalog.selectedSurfaceId;
  const saved = catalog.typeSnapshot.surfaces.find(surface => surface.id === savedId);
  if (savedId != null && !saved) return undefined;
  return resolvePrintSurface(catalog, view, saved?.views.includes(view) ? saved.id : undefined);
}

export function mockupDrawsInk(mockup, product) {
  if (product.catalog && !hasCatalogSnapshot(product)) return false;
  const recipe = mockup.lifestyleRecipe ?? mockup.templateRecipe;
  if (recipe?.product?.catalog && !hasCatalogSnapshot(recipe.product)) return false;
  if (recipe && product.catalog) {
    if (!['front', 'back'].includes(recipe.view) || !hasValidCalendarMockupPage(recipe, product)) return false;
    const frozen = recipe.product ?? product;
    const rendered = frozen.catalog ? frozen : {...frozen, catalog: product.catalog};
    const catalog = rendered.catalog;
    const pinned = mockup.lifestyleRecipe
      ? recipe.surfaceId ?? resolvePrintSurface(recipe.product?.catalog, recipe.view)?.id
      : recipe.surfaceId;
    const exists = candidate => (candidate?.typeSnapshot?.surfaces || []).some(panel => panel.views.includes(recipe.view) && (pinned == null || panel.id === pinned));
    const currentPinned = calendarRecipeSurface(recipe, product)?.id ?? pinned;
    if (!exists(catalog) || !(product.catalog.typeSnapshot.surfaces || []).some(panel => panel.views.includes(recipe.view) && (currentPinned == null || panel.id === currentPinned))) return false;
    const selected = resolvePrintSurface(catalog, recipe.view, pinned);
    if (!selected) return false;
    if (mockup.lifestyleRecipe) {
      // A Lifestyle recipe never borrows ink from a peer outside its user quad.
      const owner = lifestyleFallbackSurface(rendered, recipe.view);
      return !!owner && panelDrawsInk(rendered, selected, owner, recipe.view);
    }
    return nativePrintPanels(rendered, recipe.view, pinned)
      .some(panel => panelDrawsInk(rendered, panel, selected, recipe.view));
  }
  if (mockup.recipe) return !!mockup.recipe.productSnapshot?.artworkUrl;
  if (recipe?.product) return !!(recipe.view === 'back' ? recipe.product.backArtworkUrl : recipe.product.artworkUrl);
  return !!product.artworkUrl;
}

export function countCurrentApprovedMockups(product, mockups, approvals) {
  if (product.catalog && !hasCatalogSnapshot(product)) return 0;
  const approval = approvals?.find(item => item.productId === product.id);
  if (approval) {
    if (approval.productRevision !== (product.revision ?? 0)) return 0;
    return mockups.filter(mockup => approval.mockupIds.includes(mockup.id) && mockup.productId === product.id
      && (product.catalog ? mockup.status === 'approved' : ['approved', 'ready'].includes(mockup.status))
      && !!mockup.imageUrl && ((product.catalog?.typeSnapshot?.legacyProductId === product.id && !!(mockup.templateRecipe || mockup.lifestyleRecipe)) || !Array.isArray(product.mockupIds) || product.mockupIds.includes(mockup.id))).length;
  }
  if (Array.isArray(approvals) && product.catalog) return 0;
  return mockups.filter(mockup => isCurrentApprovedMockup(mockup, product) && mockupDrawsInk(mockup, product)).length;
}
