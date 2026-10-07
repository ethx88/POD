import {MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, mockupCompositor, mockupProjection} from './catalog.mjs';
import {layersForColor, resolvePrintSurface, visualLayers} from './print-layout.mjs';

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
  if (!catalog) return null;
  const snapshot = catalog.typeSnapshot || {};
  const color = (snapshot.colors || []).find(item => item.id === catalog.selectedColorId);
  // The renderer reads the size through the resolved print zone. Sizes that paint the same pixels may share
  // approved media; syncCatalogMedia assigns different geometry only to its matching variants.
  const variant = (catalog.variants || []).find(item => item.colorId === catalog.selectedColorId && item.sizeId === catalog.selectedSizeId);
  // A recipe renders one surface, the one resolvePrintSurface picks for its view, with the print zone the
  // selected size overrides. The layouts of the other surfaces reach their own mockups, never this image.
  const surface = resolvePrintSurface(catalog, view,snapshot.kind==='calendar'?surfaceId:undefined);
  const visibleSurfaces=snapshot.kind==='calendar'?(surface?[surface]:[]):(snapshot.surfaces||[]).filter(item=>item.views.includes(view)).map(item=>resolvePrintSurface(catalog,view,item.id));
  const layouts = (catalog.layouts || []).filter(layout => visibleSurfaces.some(item=>item.id===layout.surfaceId)).map(layout => {
    const surface=visibleSurfaces.find(item=>item.id===layout.surfaceId);
    // Once a layout carries layers the compositor draws those and never reads the artwork URL of the layout,
    // which layoutWithLayers keeps in sync with the first image layer even when that layer draws nothing.
    const layered = !!layout.layers?.length;
    const layers = visualLayers(layersForColor(layout, catalog.selectedColorId));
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
  // renderProductMockup takes the export size from the print surface it resolves for the view whenever that surface
  // carries a layout, and reads the fields of the product only without one. Those fields hold the size of the front
  // surface, which syncCatalogProduct rewrites whenever a size override moves it, so reading them for a back mockup
  // retired an approved image whose own surface never moved a pixel. Without a layout the renderer draws the flat
  // artwork of the product and its placement as well, so they decide every pixel of that mockup and travel with the
  // size: leaving them out let an artwork swapped after an approval hand Shopify the image of the artwork before it.
  const flat = surface && layouts.length
    ? {exportWidth: Math.max(1, Math.round(surface.widthMm * surface.dpi / 25.4)), exportHeight: Math.max(1, Math.round(surface.heightMm * surface.dpi / 25.4))}
    : {
      exportWidth: product.exportWidth,
      exportHeight: product.exportHeight,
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
  return stableVisualValue({
    recipeRevision,
    projection,
    view,
    kind: product.kind,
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
  if (mockup.lifestyleRecipe) return catalogLifestyleMockupVariants(mockup, product);
  const recipe = mockup.templateRecipe;
  const renderedProduct = recipe?.product;
  if (!recipe || !renderedProduct) throw preflightError(`Mockup ${mockup.id} is missing its visual snapshot.`);
  if (!hasValidCalendarMockupPage(recipe, product)) {
    throw preflightError(`Mockup ${mockup.id} was approved for an older calendar page. Render and approve a current mockup before Shopify sync.`);
  }
  if (renderedProduct.catalog) {
    const rendered = catalogVisualState(renderedProduct, recipe.templateRevision, recipe.view, mockupCompositor(renderedProduct, recipe.compositor, recipe.view, recipe.surfaceId), mockupProjection(renderedProduct, recipe.projection), recipe.surfaceId);
    const colorId = renderedProduct.catalog.selectedColorId;
    const visualKey = JSON.stringify(rendered);
    const variantIds = (product.catalog.variants || []).filter(variant => {
      if (!variant.enabled || variant.colorId !== colorId) return false;
      const candidate = {...product, catalog: {...product.catalog, selectedColorId: colorId, selectedSizeId: variant.sizeId}};
      return visualKey === JSON.stringify(catalogVisualState(candidate, CURRENT_MOCKUP_RECIPE_REVISION, recipe.view, MOCKUP_COMPOSITOR, MOCKUP_PROJECTION, recipe.surfaceId));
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
export function hasValidCalendarMockupPage(recipe, product) {
  const isCalendar = item => item?.kind === 'calendar' || item?.catalog?.typeSnapshot?.kind === 'calendar' || item?.catalog?.typeSnapshot?.templateKind === 'calendar';
  if (!isCalendar(recipe.product) && !isCalendar(product)) return true;
  if (recipe.view !== 'front' || typeof recipe.surfaceId !== 'string' || !recipe.surfaceId) return false;
  return [recipe.product, product].filter(Boolean).every(item => item.catalog?.typeSnapshot?.surfaces?.some(surface =>
    surface.id === recipe.surfaceId && surface.views.includes('front') && (surface.pageRole === 'cover' || surface.pageRole === 'month')));
}

export function catalogLifestyleVisualState(product, recipe) {
  if (!product.catalog || !hasValidCalendarMockupPage(recipe, product)) return null;
  // Recipes saved before explicit panel IDs rendered the first surface of their frozen snapshot.
  // Never borrow today's editor selection for an old saved image.
  let surfaceId = recipe.surfaceId;
  try { surfaceId ??= resolvePrintSurface(recipe.product?.catalog, recipe.view)?.id; }
  catch { return null; }
  let surface;
  try { surface = resolvePrintSurface(product.catalog, recipe.view, surfaceId); }
  catch { return null; }
  if (!surface) return null;
  const catalog = product.catalog;
  const variant = catalog.variants.find(item => item.colorId === catalog.selectedColorId && item.sizeId === catalog.selectedSizeId);
  const color = variant?.colorHex ?? product.color;
  // One user quad depicts one print panel, even when the native renderer paints other panels of this view.
  // Resolve automatic text ink with the exact variant color passed to the print compositor.
  const scoped = {...product, catalog: {...catalog, selectedSurfaceId: surface.id,
    typeSnapshot: {...catalog.typeSnapshot, surfaces: catalog.typeSnapshot.surfaces.filter(item => item.id === surface.id)},
    layouts: catalog.layouts.filter(item => item.surfaceId === surface.id).map(layout => ({...layout,
      ...(layout.layers?.length ? {layers: layersForColor(layout, catalog.selectedColorId, color)} : {})}))}};
  const visual = catalogVisualState(scoped, LIFESTYLE_PROJECTION, recipe.view, MOCKUP_COMPOSITOR, LIFESTYLE_PROJECTION, surface.id);
  const {templateRevision, mockupBackgroundColor, ...printed} = visual;
  const {quad, zone, ...physicalSurface} = printed.surface;
  printed.surface = physicalSurface;
  return stableVisualValue({printed, surfaceId: surface.id,
    ...(catalog.typeSnapshot.kind === 'calendar' || catalog.typeSnapshot.templateKind === 'calendar' ? {calendarYear: catalog.typeSnapshot.calendarYear} : {}),
    backgroundUrl: recipe.backgroundUrl, maskUrl: recipe.maskUrl ?? '', quad: recipe.quad,
    texture: recipe.texture, shadow: recipe.shadow, opacity: recipe.opacity, displacement: recipe.displacement});
}

function catalogLifestyleMockupVariants(mockup, product) {
  const recipe = mockup.lifestyleRecipe;
  if (recipe.version !== 1 || recipe.projection !== LIFESTYLE_PROJECTION || recipe.compositor !== MOCKUP_COMPOSITOR
    || !['front', 'back'].includes(recipe.view) || !recipe.product?.catalog || recipe.product.id !== product.id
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
  if (mockup.productId !== product.id || !mockup.imageUrl) return false;
  if (Array.isArray(product.mockupIds) && !product.mockupIds.includes(mockup.id)) return false;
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

export function countCurrentApprovedMockups(product, mockups, approvals) {
  const approval = approvals?.find(item => item.productId === product.id);
  if (approval) {
    if (approval.productRevision !== (product.revision ?? 0)) return 0;
    return mockups.filter(mockup => approval.mockupIds.includes(mockup.id) && mockup.productId === product.id
      && (product.catalog ? mockup.status === 'approved' : ['approved', 'ready'].includes(mockup.status))
      && !!mockup.imageUrl && (!Array.isArray(product.mockupIds) || product.mockupIds.includes(mockup.id))).length;
  }
  if (Array.isArray(approvals) && product.catalog) return 0;
  return mockups.filter(mockup => isCurrentApprovedMockup(mockup, product)).length;
}
