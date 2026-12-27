import crypto from 'node:crypto';
import {shopifyMappingSummaryPair} from './shopify-mapping.mjs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAIManager, testAIConnection } from './ai.mjs';
import { migrateCatalog } from './catalog.mjs';
import { createStorage } from './storage.mjs';
import { createCatalogProduct, validateCatalogProduct, validateProductType, validateStoreOverrides, hasCatalogSnapshot } from '../shared/catalog.mjs';
import { PRODUCT_KINDS } from '../shared/product-kinds.mjs';
import { readShopifyMapping, storeCredentialIdentity, normalizeShopDomain, readShopifyOrders, reconcileShopifyProduct, syncShopifyProduct, testShopifyStore, deriveMockupApprovals, deriveApprovedMockupMediaState, validateProductTags, validateProductDescription, validateShopifyProductCatalog } from './shopify.mjs';
import { createStorefrontHandler, normalizeRemote, remoteJson, publishRemoteTemplate, discardRemoteStagedPublication, reconcileRemoteImportAttempt, readRemotePublicationCheckpoint, recordRemotePublicationPhase } from './storefront.mjs';

const PUBLIC_COLLECTIONS = new Set(['productTypes', 'designs', 'products', 'templates', 'stores', 'connections', 'orders', 'jobs', 'mockups']);
const STATE_COLLECTIONS = [...PUBLIC_COLLECTIONS];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PRODUCT_KIND_SET = new Set(PRODUCT_KINDS);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function catalogSyncFingerprint(product, storeId) {
  // Personalization slots are published through the customizer, never the Shopify listing sync.
  // Listing proofs use effective content for one store. Global legacy readiness includes every override.
  const {revision, status, createdAt, updatedAt, slots, storeOverrides, ...content} = product;
  if (hasCatalogSnapshot(product)) {
    // Catalog listings read the complete variant/layout set, not the editor's preview selection.
    const {selectedColorId, selectedSizeId, selectedSurfaceId, ...catalog} = product.catalog;
    content.catalog = catalog;
    for (const key of ['color', 'price', 'sizes']) delete content[key];
    const surfaces = catalog.typeSnapshot?.surfaces || [];
    const front = surfaces.filter(surface => surface.views.includes('front'));
    const back = surfaces.filter(surface => surface.views.includes('back'));
    const covered = surface => surface && catalog.layouts?.some(layout => layout.surfaceId === surface.id);
    // Any eligible panel can be selected and consume flat fallback. Keep this independent of preview selection.
    if ((front.length ? front.every(covered) : covered(surfaces[0]))) for (const key of ['artworkUrl', 'designId', 'placement']) delete content[key];
    if (back.length && back.every(covered)) for (const key of ['backArtworkUrl', 'backPlacement']) delete content[key];
    if (surfaces.length && surfaces.every(covered)) for (const key of ['exportWidth', 'exportHeight']) delete content[key];
    const override = storeId === undefined ? undefined : storeOverrides?.[storeId];
    if (override) {
      content.title = override.title ?? product.title;
      if (override.descriptionHtml != null || override.description != null) {
        delete content.description;
        delete content.descriptionHtml;
        if (override.descriptionHtml) content.descriptionHtml = override.descriptionHtml;
        else content.description = override.description ?? '';
      }
      const currency = String(override.currency || '').trim().toUpperCase();
      const foreignCurrency = currency !== catalog.typeSnapshot?.currency;
      content.catalog = {...catalog, typeSnapshot: {...catalog.typeSnapshot, currency},
        variants: catalog.variants.map(variant => !variant.enabled ? variant : {...variant,
          ...(Object.hasOwn(override.prices || {}, variant.id) ? {price: Number(override.prices[variant.id])} : {}),
          ...(foreignCurrency ? {cost: null} : {})})};
    }
  } else if (storeId === undefined) content.storeOverrides = storeOverrides ?? {};
  else {
    const override = storeOverrides?.[storeId];
    content.title = override?.title ?? product.title;
    if (override && (override.descriptionHtml != null || override.description != null)) {
      delete content.description;
      delete content.descriptionHtml;
      if (override.descriptionHtml) content.descriptionHtml = override.descriptionHtml;
      else content.description = override.description ?? '';
    }
  }
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return crypto.createHash('sha256').update(JSON.stringify(canonical(content))).digest('hex');
}

export async function completeProductSync(store, submitted, storeId) {
  const current = await store.get('products', submitted.id);
  const revisioned = Boolean(submitted.catalog);
  const unchanged = current && (revisioned
    ? current.catalog && current.revision === submitted.revision
    : JSON.stringify(current) === JSON.stringify(submitted));
  const conflict = () => new HttpError(409, 'Shopify đã đồng bộ bản trước. Sản phẩm cục bộ đã thay đổi; bản mới được giữ nguyên, hãy đồng bộ lại.');
  if (!unchanged) throw conflict();
  const next = {...current, status: 'synced', ...(revisioned ? {revision: current.revision + 1} : {})};
  try {
    if (storeId) {
      const mapping = await readShopifyMapping(store, storeId, submitted.id);
      return await store.commitProductSync(next, current, {storeId, expectedMapping: mapping,
        fingerprint: catalogSyncFingerprint(submitted, storeId)});
    }
    return revisioned ? await store.upsertRevision('products', next, current.revision)
      : await store.upsertSnapshot('products', next, current);
  }
  catch (error) { if (error.code === 'REVISION_CONFLICT') throw conflict(); throw error; }
}

function assertObject(value, message = 'JSON object is required') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, message);
}

function assertString(value, field, { optional = false, max = 10000 } = {}) {
  if (optional && value == null) return;
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, `Invalid ${field}`);
}

function assertId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new HttpError(400, 'Invalid id');
}

function assertFinite(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new HttpError(400, `Invalid ${field}`);
}

function validatePlacement(value, field = 'placement', aspect = 1) {
  assertObject(value, `${field} is required`);
  for (const key of ['x', 'y', 'width', 'height', 'rotation']) assertFinite(value[key], `${field}.${key}`);
  if (value.width <= 0 || value.height <= 0 || value.width > 1 || value.height > 1) throw new HttpError(400, `${field} size must be normalized`);
  if (Math.abs(value.rotation) > 3600) throw new HttpError(400, `${field}.rotation is outside the supported range`);
  const radians = value.rotation * Math.PI / 180;
  const boundWidth = Math.abs(value.width * Math.cos(radians)) + Math.abs(value.height * Math.sin(radians)) / aspect;
  const boundHeight = Math.abs(value.width * Math.sin(radians)) * aspect + Math.abs(value.height * Math.cos(radians));
  const centerX = value.x + value.width / 2;
  const centerY = value.y + value.height / 2;
  if (centerX - boundWidth / 2 < -2e-6 || centerY - boundHeight / 2 < -2e-6 || centerX + boundWidth / 2 > 1 + 2e-6 || centerY + boundHeight / 2 > 1 + 2e-6) {
    throw new HttpError(400, `${field} must stay inside the design area`);
  }
}

function validateSlots(slots, existingSlots) {
  if (slots == null) return;
  if (!Array.isArray(slots) || slots.length > 100) throw new HttpError(400, 'Invalid slots');
  const ids = new Set();
  for (const slot of slots) {
    assertObject(slot, 'Invalid slot');
    assertId(slot.id);
    if (ids.has(slot.id)) throw new HttpError(400, 'Slot ids must be unique');
    ids.add(slot.id);
    assertString(slot.label, 'slot.label', { max: 120 });
    if (!['text', 'image'].includes(slot.type) || typeof slot.required !== 'boolean') throw new HttpError(400, 'Invalid slot type or required value');
    validatePlacement({ x: slot.x, y: slot.y, width: slot.width, height: slot.height, rotation: 0 }, `slot.${slot.id}`);
    if (slot.type === 'text') {
      if (slot.color !== undefined && (typeof slot.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(slot.color))) throw new HttpError(400, 'Invalid slot color');
      // Preserve only identical saved historical rules on metadata edits. New or edited slots use current bounds.
      const unchangedHistorical = Array.isArray(existingSlots) && existingSlots.some(previous => previous?.id === slot.id && JSON.stringify(previous) === JSON.stringify(slot));
      if (unchangedHistorical) {
        if (slot.fontSize != null && (!Number.isFinite(slot.fontSize) || slot.fontSize <= 0 || slot.fontSize > 1000)) throw new HttpError(400, 'Invalid slot fontSize');
        if (slot.maxLength != null && (!Number.isInteger(slot.maxLength) || slot.maxLength < 1 || slot.maxLength > 10000)) throw new HttpError(400, 'Invalid slot maxLength');
      } else {
        if (!Number.isFinite(slot.fontSize) || slot.fontSize < 6 || slot.fontSize > 240) throw new HttpError(400, 'Invalid slot fontSize');
        if (!Number.isInteger(slot.maxLength) || slot.maxLength < 1 || slot.maxLength > 500) throw new HttpError(400, 'Invalid slot maxLength');
      }
    }
    if (slot.fit != null && !['contain', 'cover'].includes(slot.fit)) throw new HttpError(400, 'Invalid slot fit');
  }
}

function safeAssetUrl(value, field) {
  if (value == null || value === '') return;
  if (typeof value !== 'string' || (!/^\/assets\/[0-9a-f-]+$/i.test(value) && !/^\/samples\/[A-Za-z0-9._/-]+$/.test(value)) || value.includes('..')) {
    throw new HttpError(400, `Invalid ${field}`);
  }
}

function validateRasterArtworkSource(value, field) {
  if (value == null || value === '' || /^\/assets\/[0-9a-f-]+$/i.test(value) || /^data:image\/(png|jpeg|webp);base64,/.test(value)) return;
  let pathname;
  try { pathname = decodeURIComponent(new URL(value, 'http://pod-static.invalid/').pathname); } catch { throw new HttpError(400, `Invalid ${field}`); }
  // Static artwork shares the backend raster decoder contract. Missing draft files are checked when rendered.
  if (!/\.(png|jpe?g|webp)$/i.test(pathname)) throw new HttpError(400, `Invalid ${field}: use PNG, JPEG or WebP artwork`);
}

function validateMockupTimestamp(value, field) {
  assertString(value, field, {max: 100});
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new HttpError(400, `Invalid ${field}`);
  }
}

function validateMockupComposition(recipe, field, unchangedHistorical = false) {
  assertString(recipe.backgroundUrl, `${field}.backgroundUrl`, {max: 2048});
  // Backgrounds and masks can reference bundled local photographs as well as uploaded assets.
  for (const key of ['backgroundUrl', 'maskUrl']) {
    const value = recipe[key];
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || !/^\/[A-Za-z0-9._/-]+$/.test(value) || value.includes('..')) throw new HttpError(400, `Invalid ${field}.${key}`);
  }
  if (recipe.backgroundName !== undefined) assertString(recipe.backgroundName, `${field}.backgroundName`, {max: 1000});
  if (!Array.isArray(recipe.quad) || recipe.quad.length !== 4) throw new HttpError(400, `Invalid ${field}.quad`);
  for (const point of recipe.quad) {
    assertObject(point, `Invalid ${field}.quad point`);
    for (const key of ['x', 'y']) {
      assertFinite(point[key], `${field}.quad.${key}`);
      if (point[key] < 0 || point[key] > 1) throw new HttpError(400, `Invalid ${field}.quad.${key}`);
    }
  }
  if (!unchangedHistorical) {
    let area = 0;
    const turns = recipe.quad.map((a, index) => {
      const b = recipe.quad[(index + 1) % 4], c = recipe.quad[(index + 2) % 4];
      area += a.x * b.y - b.x * a.y;
      return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    });
    if (Math.abs(area) / 2 < .002 || !(turns.every(turn => turn > 1e-6) || turns.every(turn => turn < -1e-6))) {
      throw new HttpError(400, `Invalid ${field}.quad: use a convex, consistently wound area of at least 0.002`);
    }
  }
  for (const key of ['texture', 'shadow', 'opacity', 'displacement']) {
    assertFinite(recipe[key], `${field}.${key}`);
    if (recipe[key] < 0 || recipe[key] > 100) throw new HttpError(400, `Invalid ${field}.${key}`);
  }
}

function validateCapturedMockupProduct(product, field) {
  assertObject(product, `Invalid ${field}`);
  assertString(product.title, `${field}.title`, {max: 50000});
  if (product.id !== undefined) assertId(product.id);
  for (const key of ['kind', 'color', 'status', 'createdAt']) if (product[key] !== undefined) assertString(product[key], `${field}.${key}`, {max: 240});
  for (const key of ['artworkUrl', 'backArtworkUrl']) {
    if (product[key] !== undefined && (typeof product[key] !== 'string' || product[key].length > 4096)) throw new HttpError(400, `Invalid ${field}.${key}`);
  }
  for (const key of ['price', 'exportWidth', 'exportHeight']) if (product[key] !== undefined) assertFinite(product[key], `${field}.${key}`);
  const placement = (value, label) => {
    assertObject(value, `Invalid ${label}`);
    for (const key of ['x', 'y', 'width', 'height', 'rotation']) assertFinite(value[key], `${label}.${key}`);
    if (value.width <= 0 || value.height <= 0) throw new HttpError(400, `Invalid ${label} size`);
  };
  placement(product.placement, `${field}.placement`);
  if (product.backPlacement !== undefined) placement(product.backPlacement, `${field}.backPlacement`);
  if (product.catalog === undefined) return;
  const catalog = product.catalog;
  assertObject(catalog, `Invalid ${field}.catalog`);
  assertObject(catalog.typeSnapshot, `Invalid ${field}.catalog.typeSnapshot`);
  const array = (value, label) => {
    if (!Array.isArray(value) || value.length > 10000) throw new HttpError(400, `Invalid ${label}`);
    for (const item of value) assertObject(item, `Invalid ${label} entry`);
  };
  for (const key of ['surfaces', 'colors', 'sizes']) array(catalog.typeSnapshot[key], `${field}.catalog.typeSnapshot.${key}`);
  for (const surface of catalog.typeSnapshot.surfaces) {
    assertString(surface.id, `${field}.surface.id`, {max: 1000});
    if (!Array.isArray(surface.views) || surface.views.some(view => !['front', 'back'].includes(view))) throw new HttpError(400, `Invalid ${field}.surface.views`);
    for (const key of ['widthMm', 'heightMm', 'dpi']) assertFinite(surface[key], `${field}.surface.${key}`);
  }
  array(catalog.variants, `${field}.catalog.variants`);
  array(catalog.layouts, `${field}.catalog.layouts`);
  for (const layout of catalog.layouts) {
    assertString(layout.surfaceId, `${field}.layout.surfaceId`, {max: 1000});
    if (layout.layers !== undefined) {
      array(layout.layers, `${field}.layout.layers`);
      for (const layer of layout.layers) {
        if (!['image', 'text'].includes(layer.type)) throw new HttpError(400, `Invalid ${field}.layer.type`);
        placement(layer, `${field}.layer`);
        if (typeof layer[layer.type === 'image' ? 'src' : 'text'] !== 'string') throw new HttpError(400, `Invalid ${field}.layer content`);
        if (layer.type === 'text' && layer.font !== undefined && typeof layer.font !== 'string') throw new HttpError(400, `Invalid ${field}.layer.font`);
      }
    }
  }
}

function validateMockupRecipes(record, existing) {
  if (record.recipe !== undefined) {
    const recipe = record.recipe;
    assertObject(recipe, 'Invalid mockup recipe');
    if (![1, 2].includes(recipe.version)) throw new HttpError(400, 'Invalid mockup recipe version');
    validateMockupComposition(recipe, 'recipe', JSON.stringify(recipe) === JSON.stringify(existing?.recipe));
    assertObject(recipe.productSnapshot, 'Invalid recipe.productSnapshot');
    const snapshot = recipe.productSnapshot;
    assertString(snapshot.title, 'recipe.productSnapshot.title', {max: 50000});
    if (typeof snapshot.artworkUrl !== 'string') throw new HttpError(400, 'Invalid recipe.productSnapshot.artworkUrl');
    safeAssetUrl(snapshot.artworkUrl, 'recipe.productSnapshot.artworkUrl');
    for (const key of ['exportWidth', 'exportHeight']) {
      if (snapshot[key] !== undefined && (!Number.isInteger(snapshot[key]) || snapshot[key] < 1 || snapshot[key] > 16000)) throw new HttpError(400, `Invalid recipe.productSnapshot.${key}`);
    }
    validatePlacement(snapshot.placement, 'recipe.productSnapshot.placement', (snapshot.exportWidth ?? 1800) / (snapshot.exportHeight ?? 2400));
  }
  for (const field of ['templateRecipe', 'lifestyleRecipe']) {
    const recipe = record[field];
    if (recipe === undefined) continue;
    assertObject(recipe, `Invalid ${field}`);
    if (!['front', 'back'].includes(recipe.view)) throw new HttpError(400, `Invalid ${field}.view`);
    if (field === 'templateRecipe') {
      if (![1, 2].includes(recipe.version) || (recipe.version === 2 && !['native-alpha-v3', 'native-alpha-v4'].includes(recipe.templateRevision))) throw new HttpError(400, 'Invalid template recipe version');
      for (const key of ['compositor', 'projection']) if (recipe[key] !== undefined) assertString(recipe[key], `${field}.${key}`, {max: 240});
    } else {
      if (recipe.version !== 1 || recipe.projection !== 'lifestyle-quad-v1') throw new HttpError(400, 'Invalid lifestyle recipe version');
      assertString(recipe.compositor, 'lifestyleRecipe.compositor', {max: 240});
      if (recipe.fallbackRasterization !== undefined && recipe.fallbackRasterization !== 'physical-panel-v1' && JSON.stringify(recipe) !== JSON.stringify(existing?.[field])) throw new HttpError(400, 'Invalid lifestyle fallback rasterization');
      validateMockupComposition(recipe, field, JSON.stringify(recipe) === JSON.stringify(existing?.[field]));
    }
    if (recipe.surfaceId !== undefined) assertId(recipe.surfaceId);
    // Frozen recipes retain historical layout, font and catalog rules; only their shape is checked.
    validateCapturedMockupProduct(recipe.product, `${field}.product`);
  }
}

function validateOrderRecord(record, existing) {
  let imported = false;
  if (typeof existing?.storeId === 'string' && ID_PATTERN.test(existing.storeId) &&
    typeof existing.remoteId === 'string' && /^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(existing.remoteId)) {
    try {normalizeShopDomain(existing.remoteStoreDomain); imported = true;} catch {}
  }
  // Preserve unchanged historical strings without admitting malformed types or oversized new values.
  function text(value, field, max, previous, allowEmpty = false) {
    if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || (value.length > max && value !== previous)) throw new HttpError(400, `Invalid ${field}`);
  }
  text(record.name, 'name', 240, existing?.name);
  assertId(record.storeId);
  text(record.createdAt, 'createdAt', 100, existing?.createdAt);
  for (const field of ['updatedAt', 'remoteUpdatedAt']) if (record[field] != null) text(record[field], field, 100, existing?.[field], true);
  for (const field of ['total', 'currency', 'financialStatus', 'fulfillmentStatus']) if (record[field] != null) text(record[field], field, 100, existing?.[field], true);
  if (record.remoteId != null && (typeof record.remoteId !== 'string' || !/^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(record.remoteId))) throw new HttpError(400, 'Invalid remote order identity');
  if (record.remoteStoreDomain != null) {
    try {if (normalizeShopDomain(record.remoteStoreDomain) !== record.remoteStoreDomain && record.remoteStoreDomain !== existing?.remoteStoreDomain) throw new Error('Noncanonical domain');}
    catch {throw new HttpError(400, 'Invalid remote store domain');}
  }
  if (imported && ['storeId', 'remoteId', 'remoteStoreDomain'].some(field => record[field] !== existing[field])) {
    throw new HttpError(409, 'Imported order ownership cannot be changed');
  }
  if (record.reviewStatus !== undefined && !['new', 'reviewed'].includes(record.reviewStatus)) throw new HttpError(400, 'Invalid order review status');
  if (record.lineItemsIncomplete !== undefined && typeof record.lineItemsIncomplete !== 'boolean') throw new HttpError(400, 'Invalid line-item completeness');
  if (record.lineItems === undefined) return;
  if (!Array.isArray(record.lineItems)) throw new HttpError(400, 'Invalid order line items');
  for (const [lineIndex, line] of record.lineItems.entries()) {
    assertObject(line);
    const previous = existing?.lineItems?.[lineIndex];
    for (const field of ['id', 'title', 'name', 'sku', 'variantTitle', 'customizationSnapshotId', 'customizationReviewReason']) {
      if (line[field] != null) text(line[field], `order line ${field}`, 5000, previous?.[field], true);
    }
    if (line.quantity !== undefined && (!Number.isSafeInteger(line.quantity) || line.quantity < 0)) throw new HttpError(400, 'Invalid order line quantity');
    for (const [field, kind] of [['product', 'Product'], ['variant', 'ProductVariant']]) {
      if (line[field] == null) continue;
      assertObject(line[field]);
      if (line[field].id != null && (typeof line[field].id !== 'string' || !new RegExp(`^gid://shopify/${kind}/[1-9]\\d*$`).test(line[field].id))) throw new HttpError(400, `Invalid order line ${field}`);
    }
    if (line.customAttributes === undefined) continue;
    if (!Array.isArray(line.customAttributes)) throw new HttpError(400, 'Invalid order custom attributes');
    for (const [attributeIndex, attribute] of line.customAttributes.entries()) {
      assertObject(attribute);
      const previousAttribute = previous?.customAttributes?.[attributeIndex];
      text(attribute.key, 'order attribute key', 240, previousAttribute?.key);
      text(attribute.value, 'order attribute value', 50000, previousAttribute?.value, true);
    }
  }
}

function validateRecord(collection, record, existing) {
  assertObject(record);
  if (record.id != null) assertId(record.id);
  if (collection === 'products') {
    assertString(record.title, 'title', { max: 240 });
    validateProductTags(record.tags);
    validateProductDescription(record);
    if (record.mockupBackgroundColor !== undefined && (typeof record.mockupBackgroundColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(record.mockupBackgroundColor))) throw new HttpError(400, 'Invalid mockup background: use a 6-digit hex color');
    if (!PRODUCT_KIND_SET.has(record.kind)) throw new HttpError(400, 'Invalid product kind');
    if (record.templateAssetRevision !== undefined && !(record.kind === 'pet-bowl' && record.templateAssetRevision === 'pet-bowl-r2')) throw new HttpError(400, 'Unsupported template asset revision');
    assertFinite(record.price, 'price');
    if (record.price < 0) throw new HttpError(400, 'Invalid price');
    const exportWidth = record.exportWidth ?? 1800;
    const exportHeight = record.exportHeight ?? 2400;
    for (const [field, value] of [['exportWidth', exportWidth], ['exportHeight', exportHeight]]) {
      if (!Number.isInteger(value) || value < 1 || value > 16000) throw new HttpError(400, `Invalid ${field}`);
    }
    const aspect = exportWidth / exportHeight;
    validatePlacement(record.placement, 'placement', aspect);
    if (record.backPlacement) validatePlacement(record.backPlacement, 'backPlacement', aspect);
    validateSlots(record.slots, existing?.slots);
    safeAssetUrl(record.artworkUrl, 'artworkUrl');
    safeAssetUrl(record.backArtworkUrl, 'backArtworkUrl');
    validateRasterArtworkSource(record.artworkUrl, 'artworkUrl');
    validateRasterArtworkSource(record.backArtworkUrl, 'backArtworkUrl');
    if (!['draft', 'ready', 'synced'].includes(record.status)) throw new HttpError(400, 'Invalid product status');
    if (record.catalog) {
      try { validateCatalogProduct(record); } catch (error) { throw new HttpError(400, error.message); }
      for (const layout of record.catalog.layouts) {
        safeAssetUrl(layout.artworkUrl, 'catalog artworkUrl');
        safeAssetUrl(layout.secondaryArtworkUrl, 'catalog secondaryArtworkUrl');
        for (const artworkUrl of Object.values(layout.colorArtworks || {})) safeAssetUrl(artworkUrl, 'catalog color artworkUrl');
        for (const artworkUrl of [layout.artworkUrl, layout.secondaryArtworkUrl, ...Object.values(layout.colorArtworks || {})]) validateRasterArtworkSource(artworkUrl, 'catalog artwork source');
        for (const layer of layout.layers || []) if (layer.type === 'image') validateRasterArtworkSource(layer.src, 'catalog layer source');
      }
    }
    if (!record.catalog) {
      try { validateStoreOverrides(record); } catch (error) { throw new HttpError(400, error.message); }
    }
  } else if (collection === 'productTypes') {
    try { validateProductType(record); } catch (error) { throw new HttpError(400, error.message); }
  } else if (collection === 'designs') {
    assertString(record.title, 'title', { max: 240 });
    safeAssetUrl(record.imageUrl, 'imageUrl');
    if (record.tags === undefined) record.tags = [];
    if (!Array.isArray(record.tags) || record.tags.length > 100) throw new HttpError(400, 'Invalid design tags');
    for (const tag of record.tags) assertString(tag, 'design tag', {max: 240});
  } else if (collection === 'mockups') {
    // Approved visuals require a new draft ID. Revocation itself may change status only.
    if (existing && ['approved', 'ready'].includes(existing.status) &&
      ['productId', 'imageUrl', 'recipe', 'templateRecipe', 'lifestyleRecipe'].some(field => JSON.stringify(record[field]) !== JSON.stringify(existing[field]))) {
      throw new HttpError(400, 'Approved mockup visuals cannot be replaced. Save a new draft or revoke approval before editing.');
    }
    assertString(record.title, 'title', {max: 240});
    assertId(record.productId);
    assertString(record.imageUrl, 'imageUrl', {max: 2048});
    safeAssetUrl(record.imageUrl, 'imageUrl');
    validateMockupTimestamp(record.createdAt, 'createdAt');
    if (record.updatedAt !== undefined) validateMockupTimestamp(record.updatedAt, 'updatedAt');
    if (record.status !== undefined && !['draft', 'approved', 'ready'].includes(record.status)) throw new HttpError(400, 'Invalid mockup status');
    if (record.source !== undefined) assertString(record.source, 'source', {max: 1000});
    validateMockupRecipes(record, existing);
  } else if (collection === 'templates') {
    assertString(record.title, 'title', { max: 240 });
    assertString(record.prompt, 'prompt', { max: 50000 });
  } else if (collection === 'orders') {
    validateOrderRecord(record, existing);
  } else if (collection === 'stores') {
    assertString(record.name, 'name', { max: 240 });
    record.domain = normalizeShopDomain(record.domain);
    if (record.authMode != null && !['token', 'client_credentials'].includes(record.authMode)) throw new HttpError(400, 'Invalid store auth mode');
    if (record.authMode === 'client_credentials') {
      assertString(record.clientId, 'clientId', { max: 240 });
      record.clientId = record.clientId.trim();
    }
  } else if (collection === 'connections') {
    assertString(record.name, 'name', { max: 240 });
    if (!['openai', 'anthropic', 'codex-acp', 'claude-acp'].includes(record.provider)) throw new HttpError(400, 'Invalid connection provider');
    if (record.command != null) assertString(record.command, 'command', { max: 1000 });
    if (record.args != null && (!Array.isArray(record.args) || record.args.length > 50 || record.args.some(value => typeof value !== 'string' || value.length > 2000))) throw new HttpError(400, 'Invalid connection args');
  } else if (collection === 'jobs') {
    throw new HttpError(403, 'Jobs can only be changed through the AI API');
  }
}

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== 'object') return value;
  const clean = {};
  for (const [key, child] of Object.entries(value)) {
    if (/^(secret|token|accessToken|clientSecret|apiKey|authorization)$/i.test(key)) continue;
    clean[key] = sanitize(child);
  }
  return clean;
}

// Provider text is untrusted output; merchant content and prompts remain exact.
function sanitizeProviderOutput(value) {
  if (typeof value === 'string') return value.replace(/\b(?:sk-|shpat_)[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  if (Array.isArray(value)) return value.map(sanitizeProviderOutput);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(sanitize(value)).map(([key, child]) => [key, sanitizeProviderOutput(child)]));
}

function sanitizeJob(job) {
  if (!job || typeof job !== 'object') return job;
  const clean = sanitize(job);
  for (const key of ['output', 'error', 'blocks', 'progress']) {
    if (Object.hasOwn(clean, key)) clean[key] = sanitizeProviderOutput(clean[key]);
  }
  return clean;
}

function sanitizeCredentialOutput(record) {
  const clean = sanitize(record);
  for (const key of ['error', 'capabilities']) {
    if (Object.hasOwn(clean, key)) clean[key] = sanitizeProviderOutput(clean[key]);
  }
  return clean;
}

function sanitizeAIEvent(event) {
  return event.type === 'done' ? {...sanitize(event), job: sanitizeJob(event.job)} : sanitizeProviderOutput(event);
}

function sendJson(res, status, body, origin) {
  const data = Buffer.from(JSON.stringify(sanitize(body)));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'content-length': data.length,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {})
  });
  res.end(data);
}

async function readJson(req, maxBytes = 35 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Request body is too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}

function allowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return null;
  if (origin === 'null') throw new HttpError(403, 'Origin is not allowed');
  let parsed;
  try { parsed = new URL(origin); } catch { throw new HttpError(403, 'Origin is not allowed'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || !LOOPBACK_HOSTS.has(parsed.hostname)) throw new HttpError(403, 'Origin is not allowed');
  const requestOrigin = `http://${req.headers.host}`;
  const developmentOrigins = new Set(['http://127.0.0.1:5173', 'http://localhost:5173']);
  if (origin !== requestOrigin && !developmentOrigins.has(origin)) throw new HttpError(403, 'Origin is not allowed');
  return origin;
}

function assertHost(req) {
  const host = req.headers.host;
  if (!host) throw new HttpError(400, 'Host header is required');
  let hostname;
  try { hostname = new URL(`http://${host}`).hostname; } catch { throw new HttpError(400, 'Invalid Host header'); }
  if (!LOOPBACK_HOSTS.has(hostname)) throw new HttpError(403, 'Host is not allowed');
}

async function serveFile(res, filePath, contentType, origin) {
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, { 'content-type': contentType, 'content-length': data.length, 'x-content-type-options': 'nosniff', ...(origin ? { 'access-control-allow-origin': origin } : {}) });
    res.end(data);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

const customizerAttachLocks = new Map();
async function withCustomizerAttachLock(key, operation) {
  const previous = customizerAttachLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const tail = previous.then(() => gate);
  customizerAttachLocks.set(key, tail);
  await previous;
  try { return await operation(); }
  finally { release(); if (customizerAttachLocks.get(key) === tail) customizerAttachLocks.delete(key); }
}

async function activateAttachedPublication(remote, published, assertIdentity, beforeDispatch) {
  const body = JSON.stringify({token: published.token, shopifyBinding: published.shopifyBinding});
  for (let attempt = 0; attempt < 2; attempt++) {
    await assertIdentity();
    try {
      beforeDispatch();
      const activation = await remoteJson(remote, '/api/customize/admin/activate-publication', {method: 'POST', headers: {'content-type': 'application/json'}, body});
      await assertIdentity();
      if (activation.ok !== true || !Number.isInteger(activation.version) || activation.version < 1 ||
        activation.shopifyBinding?.storeId !== published.shopifyBinding.storeId || activation.shopifyBinding?.remoteProductId !== published.shopifyBinding.remoteProductId) throw new Error('Invalid publication activation receipt');
      return activation;
    } catch (error) {
      // Retry the same idempotent target after uncertain transport/server responses.
      // A client rejection is definitive; never republish or roll back a newer activation.
      if (attempt === 1 || (error.status >= 400 && error.status < 500)) throw error;
    }
  }
}

async function finishRemotePublicationAttachment(store, storeRecord, product, remote, published, assertCurrent, beforeDispatch) {
  const {attachShopifyCustomizer, readShopifyCustomizerAttachment, assertShopifyCustomizerMapping} = await import('./shopify.mjs');
  const options = {storeId: storeRecord.id};
  const checkpoint = await readRemotePublicationCheckpoint(store, product.id, remote, published, options);
  if (checkpoint.attachmentPhase === 'discarding') {
    await assertCurrent();
    beforeDispatch();
    await discardRemoteStagedPublication(remote, published);
    await assertCurrent();
    await recordRemotePublicationPhase(store, product.id, remote, published, 'discarded', options);
    return {ok: true, discarded: true};
  }
  let metafieldDispatched = checkpoint.attachmentPhase !== 'staged', attached;
  try {
    await assertCurrent();
    await assertShopifyCustomizerMapping(storeRecord, product, store, {expectedRemoteProductId: published.shopifyBinding.remoteProductId});
    await assertCurrent();
    if (metafieldDispatched) {
      const observed = await readShopifyCustomizerAttachment(storeRecord, product, store, {expectedRemoteProductId: published.shopifyBinding.remoteProductId});
      await assertCurrent();
      if (observed) {
        if (observed.token !== published.token || new URL(observed.endpoint).href !== new URL(remote.origin).href) {
          throw new HttpError(409, 'Shopify đang tham chiếu publication khác. Giữ checkpoint để reconcile, không ghi đè token.');
        }
        attached = {id: observed.id, productId: observed.productId};
      }
    }
    if (!attached) {
      await recordRemotePublicationPhase(store, product.id, remote, published, 'attaching', options);
      await assertCurrent();
      attached = await attachShopifyCustomizer(storeRecord, product, store, {endpoint: remote.origin, token: published.token,
        expectedRemoteProductId: published.shopifyBinding.remoteProductId, beforeDispatch: () => {beforeDispatch(); metafieldDispatched = true;}});
      await assertCurrent();
    }
    await recordRemotePublicationPhase(store, product.id, remote, published, 'attached', {...options, attached});
    await assertCurrent();
    await recordRemotePublicationPhase(store, product.id, remote, published, 'activating', options);
    try {await activateAttachedPublication(remote, published, assertCurrent, beforeDispatch);}
    catch {throw new HttpError(409, 'Shopify đã nhận customizer nhưng activation chưa được xác nhận. Hãy reconcile publication trước khi thử lại.');}
    await assertCurrent();
    await recordRemotePublicationPhase(store, product.id, remote, published, 'active', options);
    return {ok: true, ...published, attached};
  } catch (error) {
    // Uncertain writes retain ownership; retries must read Shopify before activating.
    if (!metafieldDispatched || error.customizerDefinitelyRejected === true) {
      try {
        await recordRemotePublicationPhase(store, product.id, remote, published, 'discarding', options);
        await discardRemoteStagedPublication(remote, published);
        await recordRemotePublicationPhase(store, product.id, remote, published, 'discarded', options);
      } catch (cleanupError) {
        throw new HttpError(503, `Không xác nhận được cleanup publication staging. Hãy reconcile trước khi thử lại. ${cleanupError.message}`);
      }
    }
    throw error;
  }
}

export async function startServer({ port = 0, host = '127.0.0.1', dataDir = path.resolve('.pod-studio-data'), staticDir, encrypt, decrypt, workspace } = {}) {
  if (!LOOPBACK_HOSTS.has(host)) throw new Error('Admin server must bind to a loopback host');
  const store = await createStorage({ dataDir, encrypt, decrypt });
  async function mutateMockup(id, record, existing, expectedMutationVersion) {
    const previousMockups = await store.list('mockups');
    const mockups = previousMockups.filter(mockup => mockup.id !== id);
    if (record) mockups.push(record);
    const products = [];
    for (const productId of new Set([existing?.productId, record?.productId].filter(Boolean))) {
      const product = await store.get('products', productId);
      if (!product || !['ready', 'synced'].includes(product.status)) continue;
      const approval = await deriveMockupApprovals(product, mockups, store);
      const previousMedia = product.status === 'synced' ? await deriveApprovedMockupMediaState(product, previousMockups, store) : undefined;
      const mediaChanged = previousMedia && JSON.stringify(previousMedia) !== JSON.stringify(await deriveApprovedMockupMediaState(product, mockups, store));
      if (!approval.mockupIds.length || mediaChanged) products.push({...product, status: 'draft', ...(product.catalog ? {
        revision: product.revision + 1, updatedAt: new Date().toISOString(),
      } : {})});
    }
    return store.commitMockupMutation(id, record, existing, products, expectedMutationVersion);
  }
  await migrateCatalog(store);
  const ai = createAIManager(store);
  await ai.interruptStale();
  // Open event streams never end on their own, so shutdown has to end them before the server can close.
  const eventStreams = new Set();
  async function storefrontConnection() {
    const saved = await store.getSecret('settings', 'storefront');
    if (saved) {
      const value = JSON.parse(saved);
      return { remote: normalizeRemote(value.url, value.secret), source: 'saved' };
    }
    const remote = normalizeRemote(process.env.POD_CUSTOMIZE_REMOTE_URL || '', process.env.POD_CUSTOMIZE_REMOTE_TOKEN || '');
    return { remote, source: remote ? 'environment' : 'none' };
  }
  const storefrontHandler = createStorefrontHandler({
    store,
    publicBaseUrl: process.env.POD_STOREFRONT_PUBLIC_URL || '',
    allowedOrigins: (process.env.POD_STOREFRONT_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean),
    adminToken: process.env.POD_STOREFRONT_ADMIN_TOKEN || '',
    resolveRemote: async () => (await storefrontConnection()).remote,
  });

  const previews = new Map();
  const server = http.createServer(async (req, res) => {
    let origin;
    try {
      const url = new URL(req.url, 'http://localhost');
      if (await storefrontHandler(req, res, url)) return;
      assertHost(req);
      origin = allowedOrigin(req);
      if (req.method === 'POST' && !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        throw new HttpError(415, 'Content-Type must be application/json');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...(origin ? { 'access-control-allow-origin': origin } : {}),
          'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
          'access-control-allow-headers': 'content-type', 'access-control-max-age': '600'
        });
        return res.end();
      }
      if (workspace && req.method === 'GET' && url.pathname.startsWith('/api/workspace/preview/')) {
        const bytes = previews.get(url.pathname);
        if (!bytes) throw new HttpError(404, 'Preview expired');
        res.writeHead(200, {'content-type':'image/webp','cache-control':'no-store'});
        return res.end(bytes);
      }
      if (req.method === 'POST' && url.pathname === '/api/workspace/render') {
        if (!workspace?.render || origin || req.headers['x-pod-session'] !== workspace.session)
          throw new HttpError(403, 'Workspace unavailable');
        const {id, revision, background, view, save, placement} = await readJson(req,4096);
        assertId(id);
        const product = await store.get('products',id);
        if (!product || product.revision !== revision) throw new HttpError(409, 'Tải lại sản phẩm.');
        if (!['front','back'].includes(view) || typeof background !== 'string' || !/^#[0-9a-f]{6}$/i.test(background))
          throw new HttpError(400,'Kiểm tra góc nhìn và mã màu.');
        if (placement != null) {
          const layout = product.catalog?.layouts?.[0];
          if (!layout || layout.layers || layout.colorArtworks) throw new HttpError(400, 'Invalid placement');
          product.placement = placement;
          layout.placement = placement;
          try { validateCatalogProduct(product); } catch (error) { throw new HttpError(400,error.message); }
        }
        const result = await workspace.render({...product,mockupBackgroundColor:background},view,save===true);
        if (!result.bytes) return sendJson(res,200,result,origin);
        const preview = '/api/workspace/preview/' + crypto.randomUUID();
        if (previews.size >= 4) previews.delete(previews.keys().next().value);
        previews.set(preview,result.bytes);
        return sendJson(res,200,{preview},origin);
      }
      if (req.method === 'POST' && url.pathname === '/api/workspace/open') {
        if (!workspace || origin || req.headers['x-pod-session'] !== workspace.session) {
          throw new HttpError(403, 'Workspace unavailable');
        }
        const {route} = await readJson(req, 4096);
        if (typeof route !== 'string' || !route.startsWith('/')) throw new HttpError(400, 'Invalid route');
        workspace.open('#' + route);
        return sendJson(res, 200, {ok:true}, origin);
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const state = {};
        for (const collection of STATE_COLLECTIONS) {
          const records = await store.list(collection);
          state[collection] = await Promise.all(records.map(async record => {
            if (collection === 'jobs') return sanitizeJob(record);
            if (collection === 'connections') return { ...sanitizeCredentialOutput(record), hasSecret: await store.hasSecret('connection', record.id) };
            if (collection === 'stores') return { ...sanitizeCredentialOutput(record), hasSecret: await store.hasSecret('store', record.id) };
            return record;
          }));
        }
        state.mockupApprovals = await Promise.all(state.products.map(product => deriveMockupApprovals(product, state.mockups, store)));
        const remoteMaps = await store.list('remoteMaps');
        const currentStoreIds = new Set(state.stores.map(record => record.id));
        state.listingSummaries = remoteMaps.flatMap(record => {
          const pair = shopifyMappingSummaryPair(record);
          if (!pair || !currentStoreIds.has(pair.storeId) || !state.products.some(product => product.id === pair.productId)) return [];
          const mapping = {...record, ...pair};
          const hasError = Boolean(mapping.needsReconcile || mapping.lastError);
          const localProduct = state.products.find(product => product.id === mapping.productId);
          const outdated = localProduct && mapping.remoteId && mapping.localProductFingerprint !== catalogSyncFingerprint(localProduct, mapping.storeId);
          const status = mapping.syncInProgress
            ? 'syncing'
            : hasError
              ? 'error'
              : outdated
                ? 'outdated'
                : typeof mapping.status === 'string' && mapping.status
                ? mapping.status
                : mapping.remoteId
                  ? 'synced'
                  : 'pending';
          return [{
            productId: mapping.productId,
            storeId: mapping.storeId,
            ...(typeof mapping.remoteId === 'string' ? { remoteProductId: mapping.remoteId } : {}),
            status,
            ...(!mapping.syncInProgress && !hasError && !outdated && typeof mapping.updatedAt === 'string' ? { syncedAt: mapping.updatedAt } : {}),
          }];
        });
        return sendJson(res, 200, state, origin);
      }

      if (url.pathname === '/api/storefront/connection' && req.method === 'GET') {
        const { remote, source } = await storefrontConnection();
        return sendJson(res, 200, { url: remote?.origin || '', hasSecret: Boolean(remote), source }, origin);
      }
      if (url.pathname === '/api/storefront/connection' && req.method === 'POST') {
        const body = await readJson(req);
        assertObject(body);
        assertString(body.url, 'url', { max: 2048 });
        assertString(body.secret, 'secret', { optional: true, max: 4096 });
        const current = (await storefrontConnection()).remote;
        let requested;
        try { requested = new URL(body.url).origin; } catch { throw new HttpError(400, 'Invalid storefront URL'); }
        const secret = body.secret || (requested === current?.origin ? current.token : '');
        let remote;
        try { remote = normalizeRemote(body.url, secret); } catch (error) { throw new HttpError(400, error.message); }
        if (!remote) throw new HttpError(400, 'HTTPS endpoint and admin token are required');
        const persistence = await store.setSecret('settings', 'storefront', JSON.stringify({ url: remote.origin, secret: remote.token }));
        return sendJson(res, 200, { url: remote.origin, hasSecret: true, source: 'saved', ...persistence }, origin);
      }
      if (url.pathname === '/api/storefront/connection/test' && req.method === 'POST') {
        const { remote } = await storefrontConnection();
        if (!remote) throw new HttpError(400, 'Chưa cấu hình dịch vụ cá nhân hóa HTTPS.');
        const result = await remoteJson(remote, '/api/customize/admin/status');
        if (result.service !== 'pod-studio-storefront' || result.ok !== true) throw new HttpError(502, 'Endpoint không phải dịch vụ POD Studio hợp lệ.');
        return sendJson(res, 200, { ok: true, message: 'Đã kết nối dịch vụ cá nhân hóa HTTPS.' }, origin);
      }

      let match = /^\/api\/records\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const collection = decodeURIComponent(match[1]);
        if (!PUBLIC_COLLECTIONS.has(collection)) throw new HttpError(404, 'Unknown collection');
        const body = await readJson(req);
        assertObject(body);
        const id = body.id || crypto.randomUUID();
        assertId(id);
        const recordMutationVersion = store.mutationVersion();
        let orderWriter = store;
        if (collection === 'orders' && typeof body.storeId === 'string' && typeof body.remoteId === 'string' &&
          /^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(body.remoteId)) {
          const owner = await store.get('stores', body.storeId);
          let currentOwner = false;
          try {currentOwner = owner && normalizeShopDomain(body.remoteStoreDomain) === normalizeShopDomain(owner.domain);} catch {}
          if (currentOwner) orderWriter = store.forStoreIdentity(owner);
        }
        const existing = await store.get(collection, id);
        if (collection === 'mockups' && req.headers['if-none-match'] === '*' && existing) throw new HttpError(412, 'Mockup already exists; undo did not overwrite it.');
        const reviewOnlyOrder = collection === 'orders' && existing && Object.keys(body).length === 2 &&
          Object.hasOwn(body, 'id') && Object.hasOwn(body, 'reviewStatus');
        if (reviewOnlyOrder) {
          if (!['new', 'reviewed'].includes(body.reviewStatus)) throw new HttpError(400, 'Invalid order review status');
          return sendJson(res, 200, await orderWriter.commitOrderRecord({...existing, reviewStatus: body.reviewStatus}, existing), origin);
        }
        let record = { ...existing, ...body, id };
        // An explicit catalog edit replaces the legacy-only revision with its captured snapshot revision.
        if (collection === 'products' && existing?.kind === 'pet-bowl' && existing.templateAssetRevision === 'pet-bowl-r2'
          && Object.hasOwn(body, 'catalog') && body.catalog && !Object.hasOwn(body, 'templateAssetRevision')) delete record.templateAssetRevision;
        if (collection === 'products' && hasCatalogSnapshot(existing) && !record.catalog) {
          throw new HttpError(400, 'A valid catalog snapshot cannot be cleared; edit its catalog fields explicitly');
        }
        if (collection === 'productTypes') {
          // Omitted old-kind metadata is cleared only when the type actually changes kind.
          if (existing && record.kind !== existing.kind) {
            if (existing.kind === 'calendar' && record.kind !== 'calendar' && !Object.hasOwn(body, 'calendarYear')) delete record.calendarYear;
            if (existing.kind === 'pet-bowl' && record.kind !== 'pet-bowl' && !Object.hasOwn(body, 'templateAssetRevision')) delete record.templateAssetRevision;
          }
          if (Object.hasOwn(body, 'calendarYear') && body.calendarYear === null) throw new HttpError(400, 'Invalid calendar year');
          if (existing) {
            if (!Number.isInteger(body.revision) || body.revision !== existing.revision) throw new HttpError(409, 'Product type revision conflict');
            record = { ...record, revision: existing.revision + 1, createdAt: existing.createdAt, updatedAt: new Date().toISOString() };
          } else {
            const now = new Date().toISOString();
            record = { ...record, revision: 1, createdAt: record.createdAt || now, updatedAt: now };
          }
        }
        if (collection === 'products' && record.catalog) {
          if (existing?.catalog) {
            if (!Number.isInteger(body.revision) || body.revision !== existing.revision) throw new HttpError(409, 'Product revision conflict');
            record = { ...record, revision: existing.revision + 1, createdAt: existing.createdAt };
            // Override edits invalidate only their store mapping; shared content changes demote global readiness.
            if (record.status === 'synced' && (existing.status !== 'synced' || catalogSyncFingerprint(record) !== catalogSyncFingerprint(existing))) record.status = 'draft';
          } else {
            record = { ...record, revision: Number.isInteger(record.revision) && record.revision >= 1 ? record.revision : 1 };
            if (record.status === 'synced') record.status = 'draft';
          }
        }
        if (collection === 'products' && !record.catalog && existing?.status === 'synced' && record.status === 'synced' &&
          catalogSyncFingerprint(record) !== catalogSyncFingerprint(existing)) record.status = 'draft';
        const secret = record.secret;
        delete record.secret;
        for (const field of ['connected', 'error', 'hasSecret', 'lastSync']) {
          if (Object.hasOwn(body, field)) delete record[field];
        }
        validateRecord(collection, record, existing);
        if (collection === 'mockups') {
          return sendJson(res, 200, await mutateMockup(id, record, existing, recordMutationVersion), origin);
        }
        if (collection === 'products' && record.status === 'ready') {
          const approval = await deriveMockupApprovals(record, await store.list('mockups'), store);
          if (!approval.mockupIds.length) throw new HttpError(400, 'Hãy duyệt ít nhất một mockup có thiết kế hiện tại trước khi lưu sản phẩm sẵn sàng.');
        }
        if (collection === 'products' && record.storeOverrides) {
          const storeIds = (await store.list('stores')).map(storeRecord => storeRecord.id);
          try { validateStoreOverrides(record, storeIds); } catch (error) { throw new HttpError(400, error.message); }
        }
        if (secret != null && !['stores', 'connections'].includes(collection)) throw new HttpError(400, 'Secrets are not accepted for this collection');
        if (secret != null && typeof secret !== 'string') throw new HttpError(400, 'Secret must be a string');
        const replacement = typeof secret === 'string' && secret.trim() ? secret : undefined;
        if (collection === 'connections' || collection === 'stores') {
          const providerChanged = collection === 'connections' && existing && existing.provider !== record.provider;
          const identityChanged = collection === 'stores' && existing && storeCredentialIdentity(existing) !== storeCredentialIdentity(record);
          if (identityChanged && !replacement) throw new HttpError(400, 'Đổi Shopify domain hoặc phương thức xác thực cần credential mới. Credential cũ không được dùng cho identity khác.');
          const acp = collection === 'connections' && record.provider.endsWith('-acp');
          if (providerChanged && !acp && !replacement) throw new HttpError(400, 'Đổi API provider cần API key mới. Credential cũ không được dùng cho provider khác.');
          if (providerChanged || identityChanged) {
            if (identityChanged) delete record.lastSync;
            delete record.connected;
            delete record.error;
            delete record.capabilities;
          }
          const result = await store.upsertCredential(collection, record, {secret: acp ? undefined : replacement, clearSecret: acp, expectedRecord: existing});
          return sendJson(res, 200, {...sanitizeCredentialOutput(result.record), hasSecret: await store.hasSecret(collection === 'stores' ? 'store' : 'connection', id),
            ...(result.credentialStorage ? {credentialStorage: result.credentialStorage} : {})}, origin);
        }
        const productAdmission = collection === 'products' ? {
          requiredStoreIds: Object.keys(record.storeOverrides || {}),
          ...(record.status === 'ready' ? {expectedMutationVersion: recordMutationVersion} : {}),
          ...(record.catalog && record.catalog.typeId !== existing?.catalog?.typeId ? {requiredProductTypeId: record.catalog.typeId} : {}),
        } : {};
        const isRevisioned = collection === 'productTypes' || (collection === 'products' && record.catalog);
        const saved = collection === 'orders'
          ? await orderWriter.commitOrderRecord(record, existing)
          : isRevisioned
          ? await store.upsertRevision(collection, record, existing ? body.revision : null,
            {...productAdmission, ...(collection === 'products' && record.status === 'ready' ? {expectedMutationVersion: recordMutationVersion} : {})})
          : collection === 'products'
          ? existing ? await store.upsertSnapshot(collection, record, existing, productAdmission) : await store.upsertRevision(collection, record, null, productAdmission)
          : await store.upsert(collection, record);
        return sendJson(res, 200, saved, origin);
      }

      if (req.method === 'POST' && url.pathname === '/api/catalog/batch') {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.batchId);
        assertId(body.designId);
        if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) throw new HttpError(400, 'Invalid catalog batch items');
        const design = await store.get('designs', body.designId);
        if (!design) throw new HttpError(404, 'Design not found');
        const products = [];
        const errors = [];
        for (const item of body.items) {
          try {
            assertObject(item, 'Invalid catalog batch item');
            assertId(item.typeId);
            assertId(item.productId);
            const type = await store.get('productTypes', item.typeId);
            if (!type) throw new HttpError(404, 'Product type not found');
            if (type.status !== 'ready') throw new HttpError(409, 'Product type must be ready');
            const existing = await store.get('products', item.productId);
            if (existing) {
              if (!existing.catalog || existing.catalog.batchId !== body.batchId || existing.catalog.typeId !== type.id || existing.designId !== design.id) {
                throw new HttpError(409, 'Product id is already used by another catalog item');
              }
            }
            let created;
            try {
              created = createCatalogProduct(type, design, {
                id: item.productId, batchId: body.batchId, colorIds: item.colorIds, sizeIds: item.sizeIds,
              });
            } catch (error) {
              if (existing?.catalog && existing.catalog.typeRevision !== type.revision) {
                throw new HttpError(409, 'Product type revision changed; review this catalog item before updating it');
              }
              throw error;
            }
            const nextSelection = created.catalog.variants.map(variant => `${variant.colorId}:${variant.sizeId}`).sort();
            if (existing) {
              const currentSelection = existing.catalog.variants.map(variant => `${variant.colorId}:${variant.sizeId}`).sort();
              if (JSON.stringify(currentSelection) === JSON.stringify(nextSelection)) {
                await store.assertProductTypeReference(type.id);
                products.push(existing);
                continue;
              }
              if (existing.catalog.typeRevision !== type.revision) {
                throw new HttpError(409, 'Product type revision changed; review this catalog item before updating it');
              }
              if (existing.status !== 'draft') throw new HttpError(409, 'Only draft products can be updated by a catalog batch');
              const currentVariants = new Map(existing.catalog.variants.map(variant => [variant.id, variant]));
              const variants = created.catalog.variants.map(variant => currentVariants.get(variant.id) || variant);
              const storeIds = (await store.list('stores')).map(storeRecord => storeRecord.id);
              validateStoreOverrides(existing, storeIds);
              const variantIds = new Set(variants.map(variant => variant.id));
              const storeOverrides = existing.storeOverrides && Object.fromEntries(Object.entries(existing.storeOverrides).map(([storeId, override]) => [
                storeId,
                {...override, prices: Object.fromEntries(Object.entries(override.prices).filter(([variantId]) => variantIds.has(variantId)))},
              ]));
              const enabledVariants = variants.filter(variant => variant.enabled);
              if (enabledVariants.length > 2048) throw new HttpError(400, 'Catalog batch selections support at most 2048 enabled variants');
              const currentSelected = variants.find(variant =>
                variant.colorId === existing.catalog.selectedColorId && variant.sizeId === existing.catalog.selectedSizeId);
              const selected = currentSelected && (currentSelected.enabled || !enabledVariants.length)
                ? currentSelected
                : enabledVariants[0] || variants[0];
              const updated = {
                ...existing,
                ...(storeOverrides ? {storeOverrides} : {}),
                color: selected.colorHex,
                price: selected.price,
                sizes: [...new Set(enabledVariants.map(variant => variant.sizeName))],
                revision: existing.revision + 1,
                catalog: {
                  ...existing.catalog,
                  variants,
                  selectedColorId: selected.colorId,
                  selectedSizeId: selected.sizeId,
                },
              };
              validateRecord('products', updated);
              products.push(await store.upsertRevision('products', updated, existing.revision, {requiredProductTypeId: type.id}));
              continue;
            }
            if (created.catalog.variants.filter(variant => variant.enabled).length > 2048) throw new HttpError(400, 'Catalog batch selections support at most 2048 enabled variants');
            validateRecord('products', created);
            try {
              products.push(await store.upsertRevision('products', created, null, {requiredProductTypeId: type.id}));
            } catch (error) {
              if (error.code !== 'REVISION_CONFLICT' || error.reason === 'PRODUCT_TYPE_MISSING') throw error;
              const winner = await store.get('products', item.productId);
              const winnerSelection = winner?.catalog?.variants.map(variant => `${variant.colorId}:${variant.sizeId}`).sort();
              if (winner?.catalog?.batchId === body.batchId && winner.catalog.typeId === type.id && winner.designId === design.id &&
                  JSON.stringify(winnerSelection) === JSON.stringify(nextSelection)) {
                await store.assertProductTypeReference(type.id);
                products.push(winner);
                continue;
              }
              throw error;
            }
          } catch (error) {
            errors.push({
              productId: item?.productId,
              typeId: item?.typeId,
              status: error.status || (error.code === 'REVISION_CONFLICT' ? 409 : 400),
              error: error.message,
            });
          }
        }
        return sendJson(res, 200, { products, errors }, origin);
      }

      match = /^\/api\/records\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && match) {
        const collection = decodeURIComponent(match[1]);
        const id = decodeURIComponent(match[2]);
        if (!PUBLIC_COLLECTIONS.has(collection)) throw new HttpError(404, 'Unknown collection');
        assertId(id);
        if (collection === 'mockups') {
          const version = store.mutationVersion();
          const existing = await store.get('mockups', id);
          await mutateMockup(id, null, existing, version);
          return sendJson(res, 200, {ok: true}, origin);
        }
        if (collection === 'jobs') {
          const job = await store.get('jobs', id);
          if (ai.isActive(id) || ['queued', 'running'].includes(job?.status)) throw new HttpError(409, 'Hãy hủy và chờ tác vụ kết thúc trước khi xóa.');
        }
        if (collection === 'productTypes') {
          if (PRODUCT_KINDS.some(kind => id === `generic-${kind}`)) {
            throw new HttpError(409, 'Mẫu mặc định chỉ có thể lưu trữ, không thể xóa.');
          }
          const used = (await store.list('products')).some(product => product.catalog?.typeId === id);
          if (used) throw new HttpError(409, 'Product type is in use and must be archived instead');
        }
        if (collection === 'stores') {
          const used = (await store.list('products')).some(product => Object.hasOwn(product.storeOverrides || {}, id));
          if (used) throw new HttpError(409, 'Hãy tắt cấu hình riêng của cửa hàng trên các sản phẩm trước khi xóa cửa hàng.');
        }
        await store.delete(collection, id, collection === 'stores' ? {requireUnusedStore: true}
          : collection === 'productTypes' ? {requireUnusedProductType: true} : {});
        return sendJson(res, 200, { ok: true }, origin);
      }

      if (req.method === 'POST' && url.pathname === '/api/assets') {
        const body = await readJson(req);
        const { path: localPath, ...asset } = await store.saveAsset(body);
        return sendJson(res, 201, asset, origin);
      }

      match = /^\/assets\/([0-9a-f-]+)$/.exec(url.pathname);
      if (req.method === 'GET' && match) {
        const asset = await store.assetById(match[1]);
        if (!asset || !(await serveFile(res, asset.path, asset.mimeType, origin))) throw new HttpError(404, 'Asset not found');
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/ai/run') {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.connectionId);
        assertString(body.prompt, 'prompt', { max: 100000 });
        if (!['chat', 'image', 'mockup'].includes(body.kind)) throw new HttpError(400, 'Invalid AI job kind');
        if (body.referenceAssetIds != null && (!Array.isArray(body.referenceAssetIds) || body.referenceAssetIds.length > 20 || body.referenceAssetIds.some(id => !ID_PATTERN.test(id)))) throw new HttpError(400, 'Invalid reference assets');
        const connection = await store.get('connections', body.connectionId);
        if (!connection) throw new HttpError(404, 'Connection not found');
        const job = {
          id: crypto.randomUUID(), kind: body.kind, status: 'queued', prompt: body.prompt,
          createdAt: new Date().toISOString(), connectionId: body.connectionId,
          referenceAssetIds: body.referenceAssetIds || []
        };
        await ai.run(job, connection);
        return sendJson(res, 202, sanitizeJob(job), origin);
      }

      match = /^\/api\/ai\/commands\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && match) {
        const id = decodeURIComponent(match[1]);
        assertId(id);
        const connection = await store.get('connections', id);
        if (!connection) throw new HttpError(404, 'Connection not found');
        try {
          return sendJson(res, 200, { commands: sanitizeProviderOutput(await ai.commands(connection, { refresh: url.searchParams.get('refresh') === '1' })) }, origin);
        } catch (error) {
          throw new HttpError(502, error.message);
        }
      }

      match = /^\/api\/ai\/stream\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && match) {
        const id = decodeURIComponent(match[1]);
        assertId(id);
        const stored = await store.get('jobs', id);
        if (!stored) throw new HttpError(404, 'Job not found');
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive',
          'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff',
          ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {})
        });
        const send = event => res.write(`data: ${JSON.stringify(sanitizeAIEvent(event))}\n\n`);
        let unsubscribe;
        const finish = () => {
          clearInterval(heartbeat);
          eventStreams.delete(finish);
          unsubscribe?.();
          res.end();
        };
        const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
        eventStreams.add(finish);
        req.once('close', finish);
        unsubscribe = ai.subscribe(id, event => {
          send(event);
          if (event.type === 'done') finish();
        });
        // A settled job has no live stream: the stored record is the final event.
        if (!unsubscribe && !res.writableEnded) {
          send({ type: 'done', job: await store.get('jobs', id) });
          finish();
        }
        return;
      }

      match = /^\/api\/ai\/cancel\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const job = await ai.cancel(decodeURIComponent(match[1]));
        if (!job) throw new HttpError(404, 'Job not found');
        return sendJson(res, 200, sanitizeJob(job), origin);
      }

      match = /^\/api\/connections\/test\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const id = decodeURIComponent(match[1]);
        const connection = await store.get('connections', id);
        if (!connection) throw new HttpError(404, 'Connection not found');
        try {
          const result = await testAIConnection(connection, store);
          if (!await store.updateCredentialStatus('connections', id, connection.provider, {connected: true, capabilities: result.capabilities, error: undefined})) throw new HttpError(409, 'Connection identity changed while testing. Retry with the current connection.');
          return sendJson(res, 200, { ok: true, ...sanitizeProviderOutput(result) }, origin);
        } catch (error) {
          if (!await store.updateCredentialStatus('connections', id, connection.provider, {connected: false, error: error.message.slice(0, 1000)})) throw new HttpError(409, 'Connection identity changed while testing. Retry with the current connection.');
          throw new HttpError(502, error.message);
        }
      }

      match = /^\/api\/stores\/test\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const id = decodeURIComponent(match[1]);
        const storeRecord = await store.get('stores', id);
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        try {
          const result = await testShopifyStore(storeRecord, store);
          if (!await store.updateCredentialStatus('stores', id, storeCredentialIdentity(storeRecord), {connected: true, error: undefined})) throw new HttpError(409, 'Store identity changed while testing. Retry with the current store.');
          return sendJson(res, 200, { ok: true, shop: sanitizeProviderOutput(result) }, origin);
        } catch (error) {
          if (!await store.updateCredentialStatus('stores', id, storeCredentialIdentity(storeRecord), {connected: false, error: error.message.slice(0, 1000)})) throw new HttpError(409, 'Store identity changed while testing. Retry with the current store.');
          throw new HttpError(502, error.message);
        }
      }

      match = /^\/api\/stores\/([^/]+)\/sync$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.productId);
        if (body.publish != null && typeof body.publish !== 'boolean') throw new HttpError(400, 'publish must be boolean');
        const expectedMutationVersion = store.mutationVersion();
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        const product = await store.get('products', body.productId);
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        if (!product) throw new HttpError(404, 'Product not found');
        validateProductTags(product.tags);
        const identityStore = store.forStoreIdentity(storeRecord);
        validateShopifyProductCatalog(product);
        const result = await syncShopifyProduct(storeRecord, product, identityStore, { publish: body.publish === true, expectedMutationVersion });
        const now = new Date().toISOString();
        if (!await identityStore.updateCredentialStatus('stores', storeRecord.id, storeCredentialIdentity(storeRecord), {connected: true, error: undefined, lastSync: now})) throw new HttpError(409, 'Store identity changed while syncing. Reconcile before retrying.');
        await completeProductSync(identityStore, product, storeRecord.id);
        return sendJson(res, 200, { ok: true, publish: body.publish === true, product: result }, origin);
      }

      match = /^\/api\/stores\/([^/]+)\/customize\/reconcile$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body); assertId(body.productId);
        if (Object.keys(body).some(key => key !== 'productId')) throw new HttpError(400, 'Import recovery payload không hợp lệ.');
        const storeId = decodeURIComponent(match[1]);
        const entryVersion = store.mutationVersion();
        const [initialStore, product, mapping] = await Promise.all([store.get('stores', storeId), store.get('products', body.productId), readShopifyMapping(store, storeId, body.productId)]);
        if (!initialStore || !product || !mapping?.remoteId) throw new HttpError(404, 'Không tìm thấy cửa hàng, sản phẩm hoặc listing.');
        const identityStore = store.forStoreIdentity(initialStore);
        return await withCustomizerAttachLock(JSON.stringify([storeId, mapping.remoteId]), async () => {
          const {remote} = await storefrontConnection();
          if (!remote || !remote.origin.startsWith('https://')) throw new HttpError(400, 'Cần backend customize HTTPS để reconcile.');
          let dispatchVersion;
          async function assertRecoveryCurrent() {
            if (identityStore.mutationVersion() !== entryVersion) throw new HttpError(409, 'Dữ liệu recovery đã đổi từ lúc tiếp nhận request.');
            identityStore.assertStoreIdentity();
            const version = identityStore.mutationVersion();
            const [currentProduct, currentMapping, connection] = await Promise.all([identityStore.get('products', product.id), readShopifyMapping(identityStore, storeId, product.id), storefrontConnection()]);
            if (JSON.stringify(currentProduct) !== JSON.stringify(product) || JSON.stringify(currentMapping) !== JSON.stringify(mapping) ||
              connection.remote?.origin !== remote.origin || connection.remote?.token !== remote.token || version !== identityStore.mutationVersion()) throw new HttpError(409, 'Dữ liệu recovery đã đổi. Giữ pending import để reconcile.');
            dispatchVersion = version;
            return version;
          }
          await assertRecoveryCurrent();
          const result = await reconcileRemoteImportAttempt(identityStore, product.id, remote, {storeId, currentProduct: product, expectedRemoteProductId: mapping.remoteId,
            beforeDispatch: async () => {await assertRecoveryCurrent(); identityStore.assertStoreIdentity(); if (dispatchVersion !== identityStore.mutationVersion()) throw new HttpError(409, 'Dữ liệu recovery đã đổi trước dispatch.');},
            beforeClear: assertRecoveryCurrent});
          if (result.state === 'publication') {
            const approval = await deriveMockupApprovals(product, await identityStore.list('mockups'), identityStore);
            if (!approval.mockupIds.length || product.status !== 'synced' || mapping.syncInProgress || mapping.needsReconcile || mapping.lastError || ['failed', 'error'].includes(mapping.status) ||
              mapping.localProductFingerprint !== catalogSyncFingerprint(product, storeId)) {
              throw new HttpError(409, 'Cần sản phẩm đồng bộ và mockup duyệt hiện tại để phục hồi publication.');
            }
            const recovered = await finishRemotePublicationAttachment(identityStore, initialStore, product, remote, result.published, assertRecoveryCurrent,
              () => {identityStore.assertStoreIdentity(); if (dispatchVersion !== identityStore.mutationVersion()) throw new HttpError(409, 'Dữ liệu recovery đã đổi trước dispatch.');});
            return sendJson(res, 200, {...recovered, attemptId: result.attemptId, state: recovered.discarded ? 'discarded' : 'active'}, origin);
          }
          return sendJson(res, 200, result, origin);
        });
      }

      match = /^\/api\/stores\/([^/]+)\/customize$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.productId);
        const storeId = decodeURIComponent(match[1]);
        const entryVersion = store.mutationVersion();
        const [initialStore, initialProduct] = await Promise.all([store.get('stores', storeId), store.get('products', body.productId)]);
        if (!initialStore || !initialProduct) throw new HttpError(404, 'Không tìm thấy cửa hàng hoặc sản phẩm.');
        const initialMapping = await readShopifyMapping(store, storeId, body.productId);
        if (!/^gid:\/\/shopify\/Product\/\d+$/.test(initialMapping?.remoteId || '')) throw new HttpError(409, 'Cần đồng bộ sản phẩm tới cửa hàng này trước khi gắn cá nhân hóa.');
        return await withCustomizerAttachLock(JSON.stringify([storeId, initialMapping.remoteId]), async () => {
        if (store.mutationVersion() !== entryVersion) throw new HttpError(409, 'Dữ liệu attachment đã đổi từ lúc tiếp nhận request.');
        const storeRecord = await store.get('stores', storeId);
        const product = await store.get('products', body.productId);
        if (!storeRecord || !product) throw new HttpError(404, 'Không tìm thấy cửa hàng hoặc sản phẩm.');
        const { remote } = await storefrontConnection();
        if (!remote || !remote.origin.startsWith('https://')) throw new HttpError(400, 'Cần cấu hình dịch vụ cá nhân hóa HTTPS trước khi gắn lên Shopify.');
        const mapping = await readShopifyMapping(store, storeRecord.id, product.id);
        if (mapping?.remoteId !== initialMapping.remoteId) throw new HttpError(409, 'Shopify listing đã đổi trong lúc chờ gắn cá nhân hóa. Hãy reconcile trước khi thử lại.');
        if (!/^gid:\/\/shopify\/Product\/\d+$/.test(mapping?.remoteId || '')) throw new HttpError(409, 'Cần đồng bộ sản phẩm tới cửa hàng này trước khi gắn cá nhân hóa.');
        if (product.status !== 'synced' || mapping.syncInProgress || mapping.needsReconcile || mapping.lastError || ['failed', 'error'].includes(mapping.status) ||
          mapping.localProductFingerprint !== catalogSyncFingerprint(product, storeRecord.id)) {
          throw new HttpError(409, 'Sản phẩm đã thay đổi hoặc chưa có bằng chứng đồng bộ hiện tại cho cửa hàng này. Hãy đồng bộ lại trước khi gắn cá nhân hóa.');
        }
        const approval = await deriveMockupApprovals(product, await store.list('mockups'), store);
        if (!approval.mockupIds.length) throw new HttpError(409, 'Cần mockup đã duyệt có thiết kế hiện tại trước khi gắn cá nhân hóa.');
        const identityStore = store.forStoreIdentity(initialStore);
        const expectedFingerprint = catalogSyncFingerprint(product, storeRecord.id);
        let attachmentVersion;
        function assertAttachmentDispatch() {
          identityStore.assertStoreIdentity();
          if (attachmentVersion === undefined || identityStore.mutationVersion() !== attachmentVersion) {
            throw new HttpError(409, 'Dữ liệu sản phẩm hoặc mockup đã đổi trước khi gửi cá nhân hóa. Hãy thử lại với dữ liệu hiện tại.');
          }
        }
        async function assertCurrentAttachment() {
          identityStore.assertStoreIdentity();
          const version = identityStore.mutationVersion();
          if (version !== entryVersion) throw new HttpError(409, 'Dữ liệu attachment đã đổi từ lúc tiếp nhận request.');
          const [currentProduct, currentMapping] = await Promise.all([
            identityStore.get('products', product.id),
            readShopifyMapping(identityStore, storeRecord.id, product.id),
          ]);
          if (!currentProduct || JSON.stringify(currentProduct) !== JSON.stringify(initialProduct) || JSON.stringify(currentMapping) !== JSON.stringify(initialMapping)
            || currentProduct.revision !== product.revision || currentProduct.status !== product.status
            || catalogSyncFingerprint(currentProduct, storeRecord.id) !== expectedFingerprint
            || JSON.stringify(currentProduct.slots) !== JSON.stringify(product.slots)
            || currentMapping?.remoteId !== mapping.remoteId
            || currentMapping.localProductFingerprint !== mapping.localProductFingerprint
            || JSON.stringify(currentMapping.catalogVariantIds) !== JSON.stringify(mapping.catalogVariantIds)
            || currentMapping.syncInProgress || currentMapping.needsReconcile || currentMapping.lastError || ['failed', 'error'].includes(currentMapping.status)) {
            throw new HttpError(409, 'Sản phẩm hoặc Shopify listing đã đổi trong lúc gắn cá nhân hóa. Hãy reconcile trước khi thử lại.');
          }
          const currentApproval = await deriveMockupApprovals(currentProduct, await identityStore.list('mockups'), identityStore);
          if (!currentApproval.mockupIds.length) throw new HttpError(409, 'Mockup duyệt hiện tại đã bị thu hồi trong lúc gắn cá nhân hóa. Hãy duyệt lại trước khi thử lại.');
          attachmentVersion = version;
          assertAttachmentDispatch();
          identityStore.assertStoreIdentity();
        }
        const { shopifyStorefrontOrigins, assertShopifyCustomizerMapping } = await import('./shopify.mjs');
        const storefrontOrigins = await shopifyStorefrontOrigins(storeRecord, identityStore);
        await assertCurrentAttachment();
        await assertShopifyCustomizerMapping(storeRecord, product, identityStore, {expectedRemoteProductId: mapping.remoteId});
        await assertCurrentAttachment();
        const published = await publishRemoteTemplate(identityStore, product, remote, {storeId: storeRecord.id, storefrontOrigins, expectedRemoteProductId: mapping.remoteId, beforeDispatch: assertAttachmentDispatch, resumeAttachment: true});
        const result = await finishRemotePublicationAttachment(identityStore, storeRecord, product, remote, published, assertCurrentAttachment, assertAttachmentDispatch);
        if (result.discarded) throw new HttpError(409, 'Cleanup publication cũ đã hoàn tất. Hãy gắn cá nhân hóa lại để tạo publication mới.');
        return sendJson(res, 200, result, origin);
        });
      }

      match = /^\/api\/stores\/([^/]+)\/reconcile$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const body = await readJson(req);
        assertObject(body);
        assertId(body.productId);
        assertString(body.expectedRemoteUpdatedAt, 'expectedRemoteUpdatedAt', { optional: true, max: 100 });
        if (body.recoverPendingCreate !== undefined && typeof body.recoverPendingCreate !== 'boolean') throw new HttpError(400, 'Invalid recoverPendingCreate');
        const expectedMutationVersion = store.mutationVersion();
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        const product = await store.get('products', body.productId);
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        if (!product) throw new HttpError(404, 'Product not found');
        validateProductTags(product.tags);
        const result = await reconcileShopifyProduct(storeRecord, product, store.forStoreIdentity(storeRecord), { expectedRemoteUpdatedAt: body.expectedRemoteUpdatedAt, recoverPendingCreate: body.recoverPendingCreate, expectedMutationVersion });
        return sendJson(res, 200, result, origin);
      }

      match = /^\/api\/stores\/([^/]+)\/orders$/.exec(url.pathname);
      if (req.method === 'POST' && match) {
        const storeRecord = await store.get('stores', decodeURIComponent(match[1]));
        if (!storeRecord) throw new HttpError(404, 'Store not found');
        const {remote} = await storefrontConnection();
        const resolveSnapshot = remote ? async token => {
          if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,4096}$/.test(token)) return null;
          try { return await remoteJson(remote, `/api/customize/admin/snapshot-binding/${encodeURIComponent(token)}`); }
          catch (error) { if (error.status === 404) return null; throw error; }
        } : undefined;
        const orders = await readShopifyOrders(storeRecord, store.forStoreIdentity(storeRecord), undefined, {resolveSnapshot});
        return sendJson(res, 200, { orders }, origin);
      }

      if (staticDir && req.method === 'GET') {
        const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const root = path.resolve(staticDir);
        const filePath = path.resolve(root, requested);
        if (!filePath.startsWith(`${root}${path.sep}`) && filePath !== path.join(root, 'index.html')) throw new HttpError(403, 'Invalid path');
        const extensions = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
        if (await serveFile(res, filePath, extensions[path.extname(filePath)] || 'application/octet-stream', origin)) return;
        if (await serveFile(res, path.join(root, 'index.html'), 'text/html; charset=utf-8', origin)) return;
      }
      throw new HttpError(404, 'Not found');
    } catch (error) {
      const status = error.status || (error.code === 'REVISION_CONFLICT' ? 409 : 500);
      if (!res.headersSent) sendJson(res, status, { error: sanitizeProviderOutput(error.status || error.code === 'REVISION_CONFLICT' ? error.message : 'Internal server error') }, origin);
      else res.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    server,
    port: typeof address === 'object' ? address.port : port,
    store,
    close: async () => {
      for (const finish of [...eventStreams]) finish();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await ai.close();
      await store.close();
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const instance = await startServer({ port: Number(process.env.PORT || 4318) });
  console.log(`POD Studio server listening on http://127.0.0.1:${instance.port}`);
}
